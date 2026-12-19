import React, { useState } from 'react';
import { ArrowRight, CheckCircle2, LineChart, Mail, Map, ShieldAlert } from 'lucide-react';
import { AppView, ClientSite, StormWatch } from '../types';
import { ThreatBadge } from './ThreatBadge';

interface HomeViewProps {
  sites: ClientSite[];
  storms: StormWatch[];
  selectedSiteId: string;
  onNavigate: (view: AppView) => void;
  onOpenSiteMeteogram: (siteId: string) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  sites,
  storms,
  selectedSiteId,
  onNavigate,
  onOpenSiteMeteogram,
}) => {
  const [chosenSiteId, setChosenSiteId] = useState<string>(selectedSiteId || sites[0]?.id || '');
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [intakeSubmitted, setIntakeSubmitted] = useState(false);
  const [intakeForm, setIntakeForm] = useState({
    company: '',
    contactName: '',
    email: '',
    siteCount: '10–25 Sites',
    corridor: 'Greater Toronto Area',
    notes: '',
  });

  const handleIntakeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setIntakeSubmitted(true);
  };

  // Sample curve values for the illustrative preview card matching screenshot 2
  const barHeights = [18, 52, 72, 88, 60, 24, 12];

  return (
    <div className="bg-ops-grid">
      {/* Above-the-Fold Hero Section matching reference layout */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-12 pb-16 lg:pt-20 lg:pb-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          {/* Left Hero Column */}
          <div className="lg:col-span-6 space-y-7">
            <div className="text-[11px] font-mono tracking-[0.18em] text-slate-400 uppercase">
              COMMERCIAL SNOW &amp; ICE · SOUTHERN ONTARIO
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-[54px] font-display font-bold tracking-tight leading-[1.06] text-slate-50">
              Site-level winter intelligence,{' '}
              <span className="text-[#ffb32c] block sm:inline">
                hours ahead of the first flake.
              </span>
            </h1>

            <p className="text-slate-300/90 text-sm sm:text-base leading-relaxed max-w-xl">
              FOT turns raw model output into decisions your crews can act on: hyper-local forecasts
              for every property you service, phase-change timing to the hour, snow-to-liquid ratios
              that set your salt rate, and operational alerts that reach the right supervisor before
              conditions turn.
            </p>

            {/* Dual CTA Buttons */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onNavigate('map')}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold bg-[#ffb32c] hover:bg-[#f59e0b] text-[#070b10] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Map className="w-4 h-4" />
                <span>Open operations map</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => onOpenSiteMeteogram(chosenSiteId || sites[0]?.id || '')}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-medium bg-[#0c1219] hover:bg-[#131c27] text-slate-100 border border-[#223042] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LineChart className="w-4 h-4 text-slate-300" />
                <span>Open a client meteogram</span>
              </button>
            </div>

            {/* Bottom 3-Metric Strip */}
            <div className="pt-6 border-t border-[#182230] grid grid-cols-3 gap-6 max-w-md">
              <div>
                <div className="text-2xl font-mono font-semibold text-slate-100 tabular-nums">84 h</div>
                <div className="text-[10px] font-mono tracking-[0.14em] text-slate-500 mt-1">
                  HOURLY GUIDANCE
                </div>
              </div>
              <div>
                <div className="text-2xl font-mono font-semibold text-slate-100">Site-level</div>
                <div className="text-[10px] font-mono tracking-[0.14em] text-slate-500 mt-1">
                  NOT CITY-WIDE GRIDS
                </div>
              </div>
              <div>
                <div className="text-2xl font-mono font-semibold text-slate-100 tabular-nums">24/7</div>
                <div className="text-[10px] font-mono tracking-[0.14em] text-slate-500 mt-1">
                  OPERATIONAL ALERTS
                </div>
              </div>
            </div>
          </div>

          {/* Right Illustrative Preview Card */}
          <div className="lg:col-span-6">
            <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-6 space-y-5 shadow-2xl">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-[10px] font-mono tracking-[0.18em] text-slate-400">
                    ILLUSTRATIVE PREVIEW
                  </div>
                  <h2 className="text-base font-display font-semibold text-slate-100 mt-1">
                    Vaughan · Distribution Centre
                  </h2>
                  <div className="text-xs font-mono text-slate-400 mt-0.5">
                    43.8361° N, 79.4983° W · Tier II
                  </div>
                </div>
                <span className="px-2.5 py-1 text-[10px] font-mono tracking-[0.12em] font-semibold rounded border border-violet-500/40 bg-violet-950/50 text-violet-300 whitespace-nowrap">
                  FREEZING RAIN
                </span>
              </div>

              {/* Dual Bar + Curve Preview Chart */}
              <div className="pt-2">
                <svg viewBox="0 0 460 118" className="w-full h-28 block">
                  {barHeights.map((h, idx) => (
                    <rect
                      key={idx}
                      x={56 + idx * 52}
                      y={94 - h}
                      width={20}
                      height={h}
                      rx={3}
                      fill="#134e5e"
                      opacity={0.85}
                    />
                  ))}
                  <path
                    d="M 10 34 Q 130 58 220 82 T 450 48"
                    fill="none"
                    stroke="#ffb32c"
                    strokeWidth={2.4}
                    strokeLinecap="round"
                  />
                  <line x1="10" y1="95" x2="450" y2="95" stroke="#182230" strokeWidth={1} />
                </svg>
                <div className="flex items-center justify-between text-[10px] font-mono text-slate-500 px-1 pt-1">
                  <span>18:00</span>
                  <span>22:00</span>
                  <span>02:00</span>
                  <span>06:00</span>
                </div>
              </div>

              {/* Metrics Row */}
              <div className="grid grid-cols-3 gap-4 pt-4 border-t border-[#182230]">
                <div>
                  <div className="text-[10px] font-mono tracking-[0.14em] text-slate-500">ONSET</div>
                  <div className="text-sm font-mono font-semibold text-slate-100 mt-1">19:40</div>
                </div>
                <div>
                  <div className="text-[10px] font-mono tracking-[0.14em] text-slate-500">SLR</div>
                  <div className="text-sm font-mono font-semibold text-slate-100 mt-1">11:1</div>
                </div>
                <div>
                  <div className="text-[10px] font-mono tracking-[0.14em] text-slate-500">ACCUM.</div>
                  <div className="text-sm font-mono font-semibold text-slate-100 mt-1">6–9 cm</div>
                </div>
              </div>

              {/* Pretreat Directive Strip */}
              <div className="bg-[#090e14] border border-[#1a2432] rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-300">
                Pretreat 17:30–19:00. Freeze-on risk 20:10 as dew point exceeds surface temperature.
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Secondary Operational Sections */}
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pb-16 space-y-8">
        {/* Quick Jump & Active Sites Table */}
        <section className="bg-[#0c1219] border border-[#1a2432] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#182230] flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-[10px] font-mono tracking-[0.16em] text-slate-400">
                SOUTHERN ONTARIO PORTFOLIO · {sites.length} MONITORED SITES · {storms.filter((s) => s.status !== 'Archived').length} STORMS TRACKED
              </div>
              <h2 className="text-base font-display font-semibold text-slate-100 mt-0.5">
                Active Client Site Posture
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {sites.length > 0 && (
                <select
                  aria-label="Jump to site briefing"
                  value={chosenSiteId}
                  onChange={(e) => setChosenSiteId(e.target.value)}
                  className="bg-[#070b10] border border-[#1f2c3d] text-slate-200 text-xs rounded-md px-3 py-1.5 focus:outline-none focus:border-[#ffb32c]"
                >
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.siteName} ({s.municipality})
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => onOpenSiteMeteogram(chosenSiteId || sites[0]?.id || '')}
                className="px-3 py-1.5 text-xs font-semibold bg-[#ffb32c] hover:bg-[#f59e0b] text-[#070b10] rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                Inspect Meteogram
              </button>
              <button
                type="button"
                onClick={() => onNavigate('outlook')}
                className="px-3 py-1.5 text-xs font-medium bg-[#121a24] hover:bg-[#192433] text-slate-200 border border-[#223042] rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                Long-Range Outlook
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#182230] bg-[#080d13] text-[11px] font-mono text-slate-400">
                  <th className="py-2.5 px-4">THREAT</th>
                  <th className="py-2.5 px-4">CLIENT SITE</th>
                  <th className="py-2.5 px-4">MUNICIPALITY</th>
                  <th className="py-2.5 px-4 text-right">TEMP / TD</th>
                  <th className="py-2.5 px-4 text-right">WIND / GUST</th>
                  <th className="py-2.5 px-4 text-right">SLR</th>
                  <th className="py-2.5 px-4">ADVISORY DIRECTIVE</th>
                  <th className="py-2.5 px-4 text-right">METEOGRAM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#151e2a] text-sm">
                {sites.map((site) => (
                  <tr key={site.id} className="hover:bg-[#101822] transition-colors">
                    <td className="py-3 px-4 align-top">
                      <ThreatBadge level={site.threatLevel} compact />
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="font-medium text-slate-100">{site.siteName}</div>
                      <div className="text-xs text-slate-400">{site.clientName}</div>
                    </td>
                    <td className="py-3 px-4 align-top text-xs text-slate-300">
                      <div>{site.municipality}</div>
                      <div className="font-mono text-slate-500">{site.postalCode}</div>
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono text-xs tabular-nums text-slate-200 whitespace-nowrap">
                      {site.tempC.toFixed(1)}°C / {site.dewPointC.toFixed(1)}°C
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono text-xs tabular-nums text-slate-200 whitespace-nowrap">
                      {site.windKmh} / {site.windGustKmh} km/h
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono text-xs tabular-nums text-[#ffb32c] whitespace-nowrap">
                      {site.slrBaseline}:1
                    </td>
                    <td className="py-3 px-4 align-top text-xs text-slate-300 max-w-md">
                      {site.activeDirective}
                    </td>
                    <td className="py-3 px-4 align-top text-right">
                      <button
                        type="button"
                        onClick={() => onOpenSiteMeteogram(site.id)}
                        className="px-2.5 py-1 text-xs font-medium bg-[#121a24] hover:bg-[#1b2736] text-[#ffb32c] border border-[#223042] rounded transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Service Tiers & B2B Onboarding */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-3">
              <div className="text-[10px] font-mono tracking-[0.14em] text-slate-400">TIER I · REGIONAL</div>
              <h3 className="text-base font-display font-semibold text-slate-100">Corridor Core</h3>
              <div className="text-xl font-mono font-bold text-slate-100">$490 <span className="text-xs font-normal text-slate-400">/ mo</span></div>
              <ul className="space-y-2 text-xs text-slate-300 pt-2 border-t border-[#182230]">
                <li>Up to 10 pinned client sites</li>
                <li>Twice-daily GTA &amp; Golden Horseshoe briefings</li>
                <li>Hourly site meteograms &amp; SLR estimates</li>
                <li>511 camera &amp; GeoMet radar overlay access</li>
              </ul>
            </div>

            <div className="bg-[#0c1219] border border-[#ffb32c]/50 rounded-xl p-5 space-y-3">
              <div className="text-[10px] font-mono tracking-[0.14em] text-[#ffb32c]">TIER II · PORTFOLIO</div>
              <h3 className="text-base font-display font-semibold text-slate-100">Commercial Precision</h3>
              <div className="text-xl font-mono font-bold text-slate-100">$1,150 <span className="text-xs font-normal text-slate-400">/ mo</span></div>
              <ul className="space-y-2 text-xs text-slate-300 pt-2 border-t border-[#182230]">
                <li>Up to 35 pinned client sites</li>
                <li>Event-driven phase-change &amp; black-ice alerts</li>
                <li>Site-specific directive &amp; compliance logs</li>
                <li>Long-range teleconnection &amp; squall tracking</li>
              </ul>
            </div>

            <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-3">
              <div className="text-[10px] font-mono tracking-[0.14em] text-slate-400">TIER III · ENTERPRISE</div>
              <h3 className="text-base font-display font-semibold text-slate-100">24/7 Duty Desk</h3>
              <div className="text-xl font-mono font-bold text-slate-100">Custom <span className="text-xs font-normal text-slate-400">SLA</span></div>
              <ul className="space-y-2 text-xs text-slate-300 pt-2 border-t border-[#182230]">
                <li>Unlimited Ontario &amp; GTA properties</li>
                <li>Direct meteorologist storm-desk hotline</li>
                <li>Post-event forensic weather audit logs</li>
                <li>Custom pavement &amp; apron thermal tuning</li>
              </ul>
            </div>
          </div>

          <div className="lg:col-span-4 bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-display font-semibold text-slate-100">
                B2B Dispatch &amp; Onboarding
              </h2>
              <Mail className="w-4 h-4 text-[#ffb32c] shrink-0" />
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Request portfolio onboarding, custom coordinates, or a live storm-desk briefing for your Southern Ontario winter fleet.
            </p>
            <div className="text-xs font-mono text-slate-400 space-y-1 border-t border-b border-[#182230] py-3">
              <div>Desk: ops@fotmeteorology.ca</div>
              <div>Coverage: Windsor–Kingston / Barrie–Niagara</div>
            </div>

            {intakeSubmitted ? (
              <div className="bg-emerald-950/60 border border-emerald-700/60 rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-medium text-emerald-300">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Onboarding Request Logged</span>
                </div>
                <p className="text-xs text-slate-300">
                  Thank you, {intakeForm.contactName || 'Partner'}. Our duty meteorologist will reach out to {intakeForm.email || 'your team'}.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setIntakeSubmitted(false);
                    setIntakeOpen(false);
                  }}
                  className="text-xs text-[#ffb32c] hover:underline cursor-pointer"
                >
                  Submit another request
                </button>
              </div>
            ) : intakeOpen ? (
              <form onSubmit={handleIntakeSubmit} className="space-y-2.5">
                <input
                  type="text"
                  required
                  placeholder="Company / Contractor Name"
                  value={intakeForm.company}
                  onChange={(e) => setIntakeForm({ ...intakeForm, company: e.target.value })}
                  className="w-full bg-[#070b10] border border-[#1f2c3d] rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                />
                <input
                  type="text"
                  required
                  placeholder="Operations Contact Name"
                  value={intakeForm.contactName}
                  onChange={(e) => setIntakeForm({ ...intakeForm, contactName: e.target.value })}
                  className="w-full bg-[#070b10] border border-[#1f2c3d] rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                />
                <input
                  type="email"
                  required
                  placeholder="Work Email"
                  value={intakeForm.email}
                  onChange={(e) => setIntakeForm({ ...intakeForm, email: e.target.value })}
                  className="w-full bg-[#070b10] border border-[#1f2c3d] rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    className="flex-1 px-3 py-2 text-xs font-semibold bg-[#ffb32c] hover:bg-[#f59e0b] text-[#070b10] rounded-md transition-colors cursor-pointer"
                  >
                    Submit Intake
                  </button>
                  <button
                    type="button"
                    onClick={() => setIntakeOpen(false)}
                    className="px-3 py-2 text-xs font-medium bg-[#121a24] text-slate-300 rounded-md cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setIntakeOpen(true)}
                className="w-full px-4 py-2.5 text-xs font-semibold bg-[#ffb32c] hover:bg-[#f59e0b] text-[#070b10] rounded-lg transition-colors cursor-pointer"
              >
                Request Commercial Onboarding
              </button>
            )}
          </div>
        </section>

        {/* Advisory Disclaimer */}
        <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg px-4 py-3 flex items-start gap-2.5 text-xs text-slate-400">
          <ShieldAlert className="w-4 h-4 text-[#ffb32c] shrink-0 mt-0.5" />
          <span>
            Operational Notice: All meteorological briefings, phase-change alerts, and treatment directives issued by FOT Meteorological Services are advisory. Final dispatch timing, chemical rates, and field execution remain at operator discretion.
          </span>
        </div>
      </div>
    </div>
  );
};
