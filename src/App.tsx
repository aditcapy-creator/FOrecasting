import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  ADMIN_EMAIL,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  AppView,
  ClientSite,
  HourlyPoint,
  OutlookState,
  SiteLog,
  StormWatch,
  TeleconnectionItem,
  ThreatLevel,
} from './types';
import {
  DEFAULT_OUTLOOK_STATE,
  DEFAULT_SITE_LOGS,
  DEFAULT_SITES,
  DEFAULT_STORMS,
  DEFAULT_TELECONNECTIONS,
} from './data/defaults';
import { Header } from './components/Header';
import { HomeView } from './components/HomeView';
import { OperationsMapView } from './components/OperationsMapView';
import { MeteogramView } from './components/MeteogramView';
import { LongRangeOutlookView } from './components/LongRangeOutlookView';

function sanitizeId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || `item-${Date.now()}`;
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('home');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [dbSites, setDbSites] = useState<ClientSite[] | null>(null);
  const [dbStorms, setDbStorms] = useState<StormWatch[] | null>(null);
  const [dbTeleconnections, setDbTeleconnections] = useState<TeleconnectionItem[] | null>(null);
  const [dbOutlookState, setDbOutlookState] = useState<OutlookState | null>(null);
  const [siteLogs, setSiteLogs] = useState<SiteLog[]>([]);

  const [selectedSiteId, setSelectedSiteId] = useState<string>(DEFAULT_SITES[0].id);
  const [authNotice, setAuthNotice] = useState<string>('');
  const [baselineSaved, setBaselineSaved] = useState(false);

  const isAdmin = Boolean(
    user && user.email === ADMIN_EMAIL && user.emailVerified === true
  );

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
      if (u && u.email !== ADMIN_EMAIL) {
        setAuthNotice(
          `Signed in as ${u.email}. Read-only operational view active; only ${ADMIN_EMAIL} can modify sites or overrides.`
        );
      } else {
        setAuthNotice('');
      }
    });
    return unsub;
  }, []);

  // Firestore real-time listeners (public read, bounded with limit)
  useEffect(() => {
    if (!authReady) return;

    const sitesQ = query(collection(db, 'sites'), limit(50));
    const unsubSites = onSnapshot(
      sitesQ,
      (snap) => {
        if (snap.empty) {
          setDbSites([]);
        } else {
          const list: ClientSite[] = snap.docs.map((d) => ({
            ...(d.data() as Omit<ClientSite, 'id'>),
            id: d.id,
          }));
          setDbSites(list);
          setBaselineSaved(true);
        }
      },
      (err) => {
        console.warn('Sites listener fallback:', err.message);
        setDbSites([]);
      }
    );

    const stormsQ = query(collection(db, 'storms'), limit(40));
    const unsubStorms = onSnapshot(
      stormsQ,
      (snap) => {
        const list: StormWatch[] = snap.docs.map((d) => ({
          ...(d.data() as Omit<StormWatch, 'id'>),
          id: d.id,
        }));
        setDbStorms(list);
      },
      (err) => {
        console.warn('Storms listener fallback:', err.message);
        setDbStorms([]);
      }
    );

    const teleQ = query(collection(db, 'teleconnections'), limit(10));
    const unsubTele = onSnapshot(
      teleQ,
      (snap) => {
        const list: TeleconnectionItem[] = snap.docs.map((d) => d.data() as TeleconnectionItem);
        setDbTeleconnections(list);
      },
      (err) => {
        console.warn('Teleconnections listener fallback:', err.message);
        setDbTeleconnections([]);
      }
    );

    const unsubOutlook = onSnapshot(
      doc(db, 'outlookState', 'current'),
      (snap) => {
        if (snap.exists()) {
          setDbOutlookState(snap.data() as OutlookState);
        } else {
          setDbOutlookState(null);
        }
      },
      (err) => {
        console.warn('OutlookState listener fallback:', err.message);
      }
    );

    return () => {
      unsubSites();
      unsubStorms();
      unsubTele();
      unsubOutlook();
    };
  }, [authReady]);

  // Effective operational datasets (Firestore when populated, clean baseline before admin initializes DB)
  const sites = useMemo(() => {
    if (dbSites && dbSites.length > 0) return dbSites;
    return DEFAULT_SITES;
  }, [dbSites]);

  const storms = useMemo(() => {
    if (dbStorms && dbStorms.length > 0) return dbStorms;
    return DEFAULT_STORMS;
  }, [dbStorms]);

  const teleconnections = useMemo(() => {
    const order = ['AO', 'EPO', 'WPO', 'NAO', 'PNA', 'EAMT'];
    const map = new Map<string, TeleconnectionItem>();
    DEFAULT_TELECONNECTIONS.forEach((t) => map.set(t.code, t));
    (dbTeleconnections || []).forEach((t) => map.set(t.code, t));
    return order.map((c) => map.get(c)!);
  }, [dbTeleconnections]);

  const outlookState = useMemo(() => dbOutlookState || DEFAULT_OUTLOOK_STATE, [dbOutlookState]);

  // Load selected site's logs from Firestore when viewing Meteogram
  useEffect(() => {
    if (!authReady || !selectedSiteId) return;
    const isBaselineOnly = !dbSites || !dbSites.some((s) => s.id === selectedSiteId);
    if (isBaselineOnly) {
      setSiteLogs(DEFAULT_SITE_LOGS[selectedSiteId] || []);
      return;
    }

    const logsPath = `sites/${selectedSiteId}/logs`;
    const logsQ = query(
      collection(db, 'sites', selectedSiteId, 'logs'),
      orderBy('createdAt', 'desc'),
      limit(30)
    );
    const unsub = onSnapshot(
      logsQ,
      (snap) => {
        const rows: SiteLog[] = snap.docs.map((d) => {
          const data = d.data() as SiteLog & { createdAt?: { toDate?: () => Date } };
          let ts = data.timestampDisplay || '';
          if (!ts && data.createdAt && typeof data.createdAt.toDate === 'function') {
            ts = data.createdAt.toDate().toLocaleString('en-CA', {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            });
          }
          return { ...data, id: d.id, timestampDisplay: ts };
        });
        setSiteLogs(rows.length > 0 ? rows : DEFAULT_SITE_LOGS[selectedSiteId] || []);
      },
      (err) => {
        console.warn(`Logs read note (${logsPath}):`, err.message);
        setSiteLogs(DEFAULT_SITE_LOGS[selectedSiteId] || []);
      }
    );
    return unsub;
  }, [authReady, selectedSiteId, dbSites]);

  const handleSignIn = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthNotice(err instanceof Error ? err.message : 'Google Sign-In failed.');
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  // Explicit Admin action to persist initial Southern Ontario baseline into Firestore (never auto-runs on mount)
  const handleInitializeBaselineInDb = async () => {
    if (!isAdmin || !user) return;
    const batch = writeBatch(db);
    DEFAULT_SITES.forEach((s) => {
      const { id, isDefaultBaseline: _omit, ...rest } = s;
      batch.set(doc(db, 'sites', id), {
        ...rest,
        updatedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    DEFAULT_STORMS.forEach((st) => {
      const { id, ...rest } = st;
      batch.set(doc(db, 'storms', id), {
        ...rest,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    DEFAULT_TELECONNECTIONS.forEach((t) => {
      batch.set(doc(db, 'teleconnections', t.code), {
        ...t,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    });
    batch.set(doc(db, 'outlookState', 'current'), {
      ...DEFAULT_OUTLOOK_STATE,
      updatedBy: user.uid,
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
      setBaselineSaved(true);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'sites');
    }
  };

  const handleSaveSite = async (
    siteData: Omit<ClientSite, 'id' | 'updatedBy' | 'createdAt' | 'updatedAt'>,
    existingId?: string
  ) => {
    if (!isAdmin || !user) throw new Error('Admin authentication required.');
    const siteId = existingId || sanitizeId(`${siteData.siteName}-${Date.now().toString(36)}`);
    const ref = doc(db, 'sites', siteId);

    const payload = {
      siteName: siteData.siteName,
      clientName: siteData.clientName,
      municipality: siteData.municipality,
      postalCode: siteData.postalCode,
      address: siteData.address || '',
      lat: siteData.lat,
      lng: siteData.lng,
      elevationM: siteData.elevationM ?? 125,
      threatLevel: siteData.threatLevel,
      activeDirective: siteData.activeDirective,
      surfaceType: siteData.surfaceType || 'Asphalt & Concrete Walkways',
      slrBaseline: siteData.slrBaseline,
      tempC: siteData.tempC,
      dewPointC: siteData.dewPointC,
      windKmh: siteData.windKmh,
      windGustKmh: siteData.windGustKmh,
      precipType: siteData.precipType,
      precipRateMmHr: siteData.precipRateMmHr,
      snowAccum24hCm: siteData.snowAccum24hCm,
      iceAccum24hMm: siteData.iceAccum24hMm,
      hourlyForecast: (siteData.hourlyForecast || []).slice(0, 48),
      updatedBy: user.uid,
      updatedAt: serverTimestamp(),
    };

    try {
      // Check if document actually exists in Firestore (default baseline sites might not be seeded yet)
      const existingInDb = dbSites?.some((s) => s.id === siteId);
      if (existingId && existingInDb) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, {
          ...payload,
          createdAt: serverTimestamp(),
        });
      }
      setSelectedSiteId(siteId);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `sites/${siteId}`);
    }
  };

  const handleDeleteSite = async (siteId: string) => {
    if (!isAdmin) throw new Error('Admin authentication required.');
    try {
      const logsSnap = await getDocs(query(collection(db, 'sites', siteId, 'logs'), limit(50)));
      const batch = writeBatch(db);
      logsSnap.docs.forEach((d) => batch.delete(d.ref));
      batch.delete(doc(db, 'sites', siteId));
      await batch.commit();
      if (selectedSiteId === siteId) {
        const next = sites.find((s) => s.id !== siteId);
        if (next) setSelectedSiteId(next.id);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `sites/${siteId}`);
    }
  };

  const handlePublishDirective = async (
    site: ClientSite,
    newThreat: ThreatLevel,
    directiveText: string,
    complianceNote: string,
    actionTitle: string
  ) => {
    if (!isAdmin || !user) throw new Error('Admin authentication required.');
    // Ensure parent site doc exists in Firestore before writing subcollection log (Master Gate)
    const existsInDb = dbSites?.some((s) => s.id === site.id);
    if (!existsInDb) {
      await handleSaveSite(site, site.id);
    } else {
      try {
        await updateDoc(doc(db, 'sites', site.id), {
          threatLevel: newThreat,
          activeDirective: directiveText,
          updatedBy: user.uid,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `sites/${site.id}`);
      }
    }

    const logId = sanitizeId(`log-${Date.now().toString(36)}`);
    try {
      await setDoc(doc(db, 'sites', site.id, 'logs', logId), {
        siteId: site.id,
        action: actionTitle || 'Operational Directive Issued',
        threatLevel: newThreat,
        directiveText,
        complianceNote,
        operatorName: 'FOT Admin Forecaster',
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `sites/${site.id}/logs/${logId}`);
    }
  };

  const handleSaveHourlySeries = async (site: ClientSite, hourly: HourlyPoint[]) => {
    if (!isAdmin || !user) return;
    const existsInDb = dbSites?.some((s) => s.id === site.id);
    if (!existsInDb) {
      await handleSaveSite({ ...site, hourlyForecast: hourly.slice(0, 48) }, site.id);
      return;
    }
    try {
      await updateDoc(doc(db, 'sites', site.id), {
        hourlyForecast: hourly.slice(0, 48),
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `sites/${site.id}`);
    }
  };

  const handleSaveTeleconnection = async (item: TeleconnectionItem) => {
    if (!isAdmin || !user) throw new Error('Admin authentication required.');
    try {
      await setDoc(doc(db, 'teleconnections', item.code), {
        code: item.code,
        name: item.name,
        observedValue: item.observedValue,
        observedStatus: item.observedStatus,
        phase: item.phase,
        confidence: item.confidence,
        impactNote: item.impactNote,
        customCommentary: item.customCommentary || '',
        isManualOverride: item.isManualOverride,
        feedSource: item.feedSource,
        lastSyncedAt: item.lastSyncedAt,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `teleconnections/${item.code}`);
    }
  };

  const handleSaveOutlookState = async (state: OutlookState) => {
    if (!isAdmin || !user) throw new Error('Admin authentication required.');
    try {
      await setDoc(doc(db, 'outlookState', 'current'), {
        pvState: state.pvState,
        pvCouplingNote: state.pvCouplingNote,
        pvIsManualOverride: state.pvIsManualOverride,
        pvLastSyncedAt: state.pvLastSyncedAt,
        pvZonalWindSeries: state.pvZonalWindSeries.slice(0, 45),
        mjoPhase: state.mjoPhase,
        mjoAmplitude: state.mjoAmplitude,
        mjoTrajectory: state.mjoTrajectory,
        mjoPatternNote: state.mjoPatternNote,
        mjoIsManualOverride: state.mjoIsManualOverride,
        mjoLastSyncedAt: state.mjoLastSyncedAt,
        feedNotes: state.feedNotes,
        lastGlobalSyncAt: state.lastGlobalSyncAt,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'outlookState/current');
    }
  };

  const handleTriggerOutlookSync = async (): Promise<string> => {
    if (!isAdmin || !user) throw new Error('Admin authentication required.');
    const resp = await fetch('/api/feeds/outlook-sync');
    if (!resp.ok) throw new Error('Outlook feed endpoint failed.');
    const syncData = (await resp.json()) as {
      syncedAt: string;
      teleconnections: Record<string, { observedValue: number; feedSource: string }>;
      polarVortex: { pvState: OutlookState['pvState']; pvZonalWindSeries: OutlookState['pvZonalWindSeries'] };
      mjo: { mjoPhase: number; mjoAmplitude: number; mjoTrajectory: string };
      feedNoteSummary: string;
    };

    const batch = writeBatch(db);
    let skippedOverrides = 0;

    teleconnections.forEach((existingItem) => {
      if (existingItem.isManualOverride) {
        skippedOverrides += 1;
        return;
      }
      const incomingFeed = syncData.teleconnections[existingItem.code];
      const nextVal = incomingFeed ? incomingFeed.observedValue : existingItem.observedValue;
      batch.set(doc(db, 'teleconnections', existingItem.code), {
        ...existingItem,
        observedValue: nextVal,
        observedStatus: `${nextVal >= 0 ? '+' : ''}${nextVal.toFixed(2)} SD (${existingItem.phase})`,
        feedSource: incomingFeed?.feedSource || existingItem.feedSource,
        lastSyncedAt: syncData.syncedAt,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    });

    const nextOutlook: OutlookState = {
      ...outlookState,
      pvState: outlookState.pvIsManualOverride ? outlookState.pvState : syncData.polarVortex.pvState,
      pvZonalWindSeries: outlookState.pvIsManualOverride
        ? outlookState.pvZonalWindSeries
        : syncData.polarVortex.pvZonalWindSeries,
      pvLastSyncedAt: outlookState.pvIsManualOverride ? outlookState.pvLastSyncedAt : syncData.syncedAt,
      mjoPhase: outlookState.mjoIsManualOverride ? outlookState.mjoPhase : syncData.mjo.mjoPhase,
      mjoAmplitude: outlookState.mjoIsManualOverride ? outlookState.mjoAmplitude : syncData.mjo.mjoAmplitude,
      mjoTrajectory: outlookState.mjoIsManualOverride ? outlookState.mjoTrajectory : syncData.mjo.mjoTrajectory,
      mjoLastSyncedAt: outlookState.mjoIsManualOverride ? outlookState.mjoLastSyncedAt : syncData.syncedAt,
      feedNotes: syncData.feedNoteSummary,
      lastGlobalSyncAt: syncData.syncedAt,
      updatedBy: user.uid,
    };

    batch.set(doc(db, 'outlookState', 'current'), {
      ...nextOutlook,
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'outlookState/current');
    }

    return `Feed sync completed at ${syncData.syncedAt}. Preserved ${skippedOverrides} locked manual teleconnection override(s).`;
  };

  const handleSaveStorm = async (
    stormData: Omit<StormWatch, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'>,
    existingId?: string
  ) => {
    if (!isAdmin || !user) throw new Error('Admin authentication required.');
    const stormId = existingId || sanitizeId(`${stormData.stormCode}-${Date.now().toString(36)}`);
    const existsInDb = dbStorms?.some((s) => s.id === stormId);
    try {
      if (existingId && existsInDb) {
        await updateDoc(doc(db, 'storms', stormId), {
          ...stormData,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'storms', stormId), {
          ...stormData,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `storms/${stormId}`);
    }
  };

  const handleDeleteStorm = async (stormId: string) => {
    if (!isAdmin) throw new Error('Admin authentication required.');
    try {
      await deleteDoc(doc(db, 'storms', stormId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `storms/${stormId}`);
    }
  };

  return (
    <div className="min-h-screen bg-[#070b10] text-slate-100 flex flex-col">
      <Header
        activeView={activeView}
        onNavigate={setActiveView}
        user={user}
        isAdmin={isAdmin}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />

      {/* Contextual Admin Initialization / Auth Notice Bar */}
      {(authNotice || (isAdmin && !baselineSaved && dbSites !== null && dbSites.length === 0)) && (
        <div className="bg-[#0c1219] border-b border-[#17202b] px-4 sm:px-6 py-2">
          <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
            {authNotice && <span className="text-[#ffb32c]">{authNotice}</span>}
            {isAdmin && !baselineSaved && dbSites !== null && dbSites.length === 0 && (
              <div className="flex items-center gap-3 ml-auto">
                <span className="text-slate-300">
                  Firestore database is ready. Publish the Southern Ontario baseline portfolio to persist it across all sessions:
                </span>
                <button
                  type="button"
                  onClick={handleInitializeBaselineInDb}
                  className="px-3 py-1 bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] font-semibold rounded cursor-pointer whitespace-nowrap"
                >
                  Save Baseline to Firestore
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <main className="flex-1">
        {activeView === 'home' && (
          <HomeView
            sites={sites}
            storms={storms}
            selectedSiteId={selectedSiteId}
            onNavigate={setActiveView}
            onOpenSiteMeteogram={(id) => {
              setSelectedSiteId(id);
              setActiveView('meteogram');
            }}
          />
        )}

        {activeView === 'map' && (
          <OperationsMapView
            sites={sites}
            isAdmin={isAdmin}
            onOpenMeteogram={(id) => {
              setSelectedSiteId(id);
              setActiveView('meteogram');
            }}
            onSaveSite={handleSaveSite}
            onDeleteSite={handleDeleteSite}
          />
        )}

        {activeView === 'meteogram' && (
          <MeteogramView
            sites={sites}
            selectedSiteId={selectedSiteId}
            onSelectSite={setSelectedSiteId}
            siteLogs={siteLogs}
            isAdmin={isAdmin}
            onPublishDirective={handlePublishDirective}
            onSaveHourlySeries={handleSaveHourlySeries}
          />
        )}

        {activeView === 'outlook' && (
          <LongRangeOutlookView
            teleconnections={teleconnections}
            outlookState={outlookState}
            storms={storms}
            isAdmin={isAdmin}
            onSaveTeleconnection={handleSaveTeleconnection}
            onSaveOutlookState={handleSaveOutlookState}
            onSaveStorm={handleSaveStorm}
            onDeleteStorm={handleDeleteStorm}
            onTriggerOutlookSync={handleTriggerOutlookSync}
          />
        )}
      </main>

      {activeView !== 'map' && (
        <footer className="border-t border-[#17202b] bg-[#070b10] px-4 sm:px-6 py-4 text-xs text-slate-500">
          <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-3">
            <span>FOT Meteorological Services · Southern Ontario Commercial Winter Decision Support</span>
            <span>Advisory operational intelligence — field execution remains at operator discretion.</span>
          </div>
        </footer>
      )}
    </div>
  );
}
