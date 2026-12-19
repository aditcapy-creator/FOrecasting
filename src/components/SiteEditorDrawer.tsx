import React, { useEffect, useState } from 'react';
import { Crosshair, Search, Trash2, X } from 'lucide-react';
import { ClientSite, ThreatLevel } from '../types';

interface SiteEditorDrawerProps {
  open: boolean;
  editingSite: ClientSite | null;
  pickedCoords: { lat: number; lng: number } | null;
  isPickingLocation: boolean;
  onTogglePickLocation: (active: boolean) => void;
  onClose: () => void;
  onSave: (siteData: Omit<ClientSite, 'id' | 'updatedBy' | 'createdAt' | 'updatedAt'>, existingId?: string) => Promise<void>;
  onDelete: (siteId: string) => Promise<void>;
}

export const SiteEditorDrawer: React.FC<SiteEditorDrawerProps> = ({
  open,
  editingSite,
  pickedCoords,
  isPickingLocation,
  onTogglePickLocation,
  onClose,
  onSave,
  onDelete,
}) => {
  const [siteName, setSiteName] = useState('');
  const [clientName, setClientName] = useState('');
  const [municipality, setMunicipality] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [address, setAddress] = useState('');
  const [lat, setLat] = useState('43.6532');
  const [lng, setLng] = useState('-79.3832');
  const [elevationM, setElevationM] = useState('125');
  const [threatLevel, setThreatLevel] = useState<ThreatLevel>('YELLOW');
  const [activeDirective, setActiveDirective] = useState('');
  const [surfaceType, setSurfaceType] = useState('Asphalt & Concrete Walkways');
  const [slrBaseline, setSlrBaseline] = useState('12');
  const [tempC, setTempC] = useState('-2.5');
  const [dewPointC, setDewPointC] = useState('-3.8');
  const [windKmh, setWindKmh] = useState('24');
  const [windGustKmh, setWindGustKmh] = useState('42');
  const [precipType, setPrecipType] = useState('Wet Snow');
  const [precipRateMmHr, setPrecipRateMmHr] = useState('1.4');
  const [snowAccum24hCm, setSnowAccum24hCm] = useState('8.5');
  const [iceAccum24hMm, setIceAccum24hMm] = useState('0.5');

  const [geoQuery, setGeoQuery] = useState('');
  const [geoResults, setGeoResults] = useState<Array<{ label: string; lat: number; lng: number; elevationM: number }>>([]);
  const [geoLoading, setGeoLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (editingSite) {
      setSiteName(editingSite.siteName);
      setClientName(editingSite.clientName);
      setMunicipality(editingSite.municipality);
      setPostalCode(editingSite.postalCode);
      setAddress(editingSite.address || '');
      setLat(String(editingSite.lat));
      setLng(String(editingSite.lng));
      setElevationM(String(editingSite.elevationM ?? 125));
      setThreatLevel(editingSite.threatLevel);
      setActiveDirective(editingSite.activeDirective);
      setSurfaceType(editingSite.surfaceType || 'Asphalt & Concrete Walkways');
      setSlrBaseline(String(editingSite.slrBaseline));
      setTempC(String(editingSite.tempC));
      setDewPointC(String(editingSite.dewPointC));
      setWindKmh(String(editingSite.windKmh));
      setWindGustKmh(String(editingSite.windGustKmh));
      setPrecipType(editingSite.precipType);
      setPrecipRateMmHr(String(editingSite.precipRateMmHr));
      setSnowAccum24hCm(String(editingSite.snowAccum24hCm));
      setIceAccum24hMm(String(editingSite.iceAccum24hMm));
    } else {
      setSiteName('');
      setClientName('');
      setMunicipality('Mississauga');
      setPostalCode('L5B 2C9');
      setAddress('');
      setLat('43.6532');
      setLng('-79.3832');
      setElevationM('125');
      setThreatLevel('YELLOW');
      setActiveDirective('Monitor pavement temperature drop; stage brine/plow crews ahead of onset.');
      setSurfaceType('Asphalt & Concrete Walkways');
      setSlrBaseline('12');
      setTempC('-2.0');
      setDewPointC('-3.5');
      setWindKmh('22');
      setWindGustKmh('38');
      setPrecipType('Wet Snow');
      setPrecipRateMmHr('1.2');
      setSnowAccum24hCm('6.0');
      setIceAccum24hMm('0.0');
    }
    setConfirmDelete(false);
    setErrorMsg('');
  }, [editingSite, open]);

  useEffect(() => {
    if (pickedCoords) {
      setLat(pickedCoords.lat.toFixed(5));
      setLng(pickedCoords.lng.toFixed(5));
    }
  }, [pickedCoords]);

  if (!open) return null;

  const handleGeocodeSearch = async () => {
    if (geoQuery.trim().length < 2) return;
    setGeoLoading(true);
    try {
      const resp = await fetch(`/api/geocode?q=${encodeURIComponent(geoQuery.trim())}`);
      if (resp.ok) {
        const data = (await resp.json()) as {
          results: Array<{ label: string; lat: number; lng: number; elevationM: number }>;
        };
        setGeoResults(data.results || []);
      }
    } finally {
      setGeoLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
      setErrorMsg('Latitude must be between -90 and 90.');
      return;
    }
    if (!Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180) {
      setErrorMsg('Longitude must be between -180 and 180.');
      return;
    }
    setSaving(true);
    try {
      await onSave(
        {
          siteName: siteName.trim(),
          clientName: clientName.trim(),
          municipality: municipality.trim(),
          postalCode: postalCode.trim().toUpperCase(),
          address: address.trim(),
          lat: parsedLat,
          lng: parsedLng,
          elevationM: Number(elevationM) || 125,
          threatLevel,
          activeDirective: activeDirective.trim(),
          surfaceType: surfaceType.trim(),
          slrBaseline: Math.max(1, Math.min(40, Number(slrBaseline) || 12)),
          tempC: Number(tempC) || 0,
          dewPointC: Number(dewPointC) || -1,
          windKmh: Math.max(0, Number(windKmh) || 0),
          windGustKmh: Math.max(0, Number(windGustKmh) || 0),
          precipType: precipType.trim() || 'None',
          precipRateMmHr: Math.max(0, Number(precipRateMmHr) || 0),
          snowAccum24hCm: Math.max(0, Number(snowAccum24hCm) || 0),
          iceAccum24hMm: Math.max(0, Number(iceAccum24hMm) || 0),
          hourlyForecast: editingSite?.hourlyForecast || [],
        },
        editingSite?.id
      );
      onTogglePickLocation(false);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save client site.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!editingSite) return;
    setSaving(true);
    try {
      await onDelete(editingSite.id);
      onTogglePickLocation(false);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete client site.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-[#0c1219]/95 backdrop-blur border border-[#1a2432] rounded-xl p-4 space-y-4 overflow-y-auto max-h-[780px] shadow-2xl">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#16202c]">
        <div>
          <h3 className="text-sm font-display font-semibold text-slate-100">
            {editingSite ? 'Edit Client Site' : 'Create Client Site'}
          </h3>
          <p className="text-xs text-slate-400">
            Pick coordinates on map, geocode postal/city, or enter lat/lng.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onTogglePickLocation(false);
            onClose();
          }}
          className="p-1 text-slate-400 hover:text-slate-100 rounded cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Location Picker & Geocode Bar */}
      <div className="bg-[#070b10] border border-[#17202b] rounded-lg p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-300">Coordinate Picker</span>
          <button
            type="button"
            onClick={() => onTogglePickLocation(!isPickingLocation)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded border transition-colors cursor-pointer ${
              isPickingLocation
                ? 'bg-[#ffb32c] text-[#070b10] border-[#ffb32c]'
                : 'bg-[#0c1219] hover:bg-[#141d29] text-[#ffb32c] border-[#1f2c3d]'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>{isPickingLocation ? 'Click Map Now...' : 'Pick Location'}</span>
          </button>
        </div>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={geoQuery}
            onChange={(e) => setGeoQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleGeocodeSearch();
              }
            }}
            placeholder="Search Ontario city or postal (e.g., Vaughan, L5B)"
            className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
          />
          <button
            type="button"
            onClick={handleGeocodeSearch}
            disabled={geoLoading}
            className="px-2.5 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
          </button>
        </div>

        {geoResults.length > 0 && (
          <div className="max-h-28 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded bg-slate-900">
            {geoResults.map((r, i) => (
              <button
                key={`${r.label}-${i}`}
                type="button"
                onClick={() => {
                  setLat(String(r.lat));
                  setLng(String(r.lng));
                  setElevationM(String(r.elevationM));
                  setGeoResults([]);
                }}
                className="w-full text-left px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="truncate">{r.label}</span>
                <span className="font-mono text-[11px] text-slate-400 shrink-0">
                  {r.lat.toFixed(3)}, {r.lng.toFixed(3)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label className="block text-slate-400 mb-1">Site Name *</label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Client Name *</label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-slate-400 mb-1">Municipality *</label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={municipality}
              onChange={(e) => setMunicipality(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Postal Code *</label>
            <input
              type="text"
              required
              minLength={3}
              maxLength={12}
              value={postalCode}
              onChange={(e) => setPostalCode(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="block text-slate-400 mb-1">Latitude *</label>
            <input
              type="number"
              step="0.00001"
              required
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Longitude *</label>
            <input
              type="number"
              step="0.00001"
              required
              value={lng}
              onChange={(e) => setLng(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Elev (m)</label>
            <input
              type="number"
              value={elevationM}
              onChange={(e) => setElevationM(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-slate-400 mb-1">Threat Level</label>
            <select
              value={threatLevel}
              onChange={(e) => setThreatLevel(e.target.value as ThreatLevel)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              <option value="GREEN">GREEN (Nominal)</option>
              <option value="YELLOW">YELLOW (Watch)</option>
              <option value="RED">RED (Action)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Precip Type</label>
            <select
              value={precipType}
              onChange={(e) => setPrecipType(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              <option value="None">None</option>
              <option value="Dry Snow">Dry Snow</option>
              <option value="Wet Snow">Wet Snow</option>
              <option value="Freezing Rain">Freezing Rain</option>
              <option value="Ice Pellets">Ice Pellets</option>
              <option value="Mixed">Mixed</option>
              <option value="Rain">Rain</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="block text-slate-400 mb-1">Temp (°C)</label>
            <input
              type="number"
              step="0.1"
              value={tempC}
              onChange={(e) => setTempC(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Dew Pt (°C)</label>
            <input
              type="number"
              step="0.1"
              value={dewPointC}
              onChange={(e) => setDewPointC(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">SLR (:1)</label>
            <input
              type="number"
              step="1"
              value={slrBaseline}
              onChange={(e) => setSlrBaseline(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-4 gap-2">
          <div>
            <label className="block text-slate-400 mb-1">Wind</label>
            <input
              type="number"
              value={windKmh}
              onChange={(e) => setWindKmh(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Gust</label>
            <input
              type="number"
              value={windGustKmh}
              onChange={(e) => setWindGustKmh(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Snow cm</label>
            <input
              type="number"
              step="0.5"
              value={snowAccum24hCm}
              onChange={(e) => setSnowAccum24hCm(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Ice mm</label>
            <input
              type="number"
              step="0.5"
              value={iceAccum24hMm}
              onChange={(e) => setIceAccum24hMm(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
        </div>

        <div>
          <label className="block text-slate-400 mb-1">Active Field Directive *</label>
          <textarea
            rows={3}
            required
            maxLength={500}
            value={activeDirective}
            onChange={(e) => setActiveDirective(e.target.value)}
            className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
          />
        </div>

        {errorMsg && (
          <div className="p-2 bg-rose-950/70 border border-rose-700/70 text-rose-300 rounded text-xs">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800">
          {editingSite ? (
            confirmDelete ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleDeleteConfirm}
                  className="px-2.5 py-1.5 text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white rounded cursor-pointer"
                >
                  Confirm Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2 py-1.5 text-xs bg-slate-800 text-slate-300 rounded cursor-pointer"
                >
                  Keep
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-400 hover:text-rose-300 hover:bg-rose-950/40 rounded cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            )
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onTogglePickLocation(false);
                onClose();
              }}
              className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 rounded cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-1.5 text-xs font-semibold bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] rounded cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Saving...' : editingSite ? 'Save Changes' : 'Create Site'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
