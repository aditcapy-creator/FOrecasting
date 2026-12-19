import React from 'react';
import { User } from 'firebase/auth';
import { LogIn, LogOut, Snowflake } from 'lucide-react';
import { AppView } from '../types';

interface HeaderProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  user: User | null;
  isAdmin: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeView,
  onNavigate,
  user,
  isAdmin,
  onSignIn,
  onSignOut,
}) => {
  const navItems: { id: AppView; label: string }[] = [
    { id: 'home', label: 'Overview' },
    { id: 'map', label: 'Operations Map' },
    { id: 'meteogram', label: 'Meteograms' },
    { id: 'outlook', label: 'Outlook' },
  ];

  return (
    <header className="sticky top-0 z-40 bg-[#070b10]/95 backdrop-blur border-b border-[#17202b]">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-6">
        {/* Left: Brand Lockup + Nav Tabs */}
        <div className="flex items-center gap-6 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex items-center gap-2.5 text-left shrink-0 cursor-pointer group"
          >
            <div className="w-8 h-8 rounded-md bg-[#ffb32c]/12 border border-[#ffb32c]/40 flex items-center justify-center text-[#ffb32c] group-hover:bg-[#ffb32c]/20 transition-colors">
              <Snowflake className="w-4 h-4" />
            </div>
            <div className="leading-none">
              <div className="text-sm font-display font-bold tracking-tight text-slate-100">
                FOT
              </div>
              <div className="text-[9px] font-mono tracking-[0.16em] text-slate-400 mt-0.5">
                METEOROLOGICAL SERVICES
              </div>
            </div>
          </button>

          <nav className="hidden md:flex items-center gap-1 text-xs font-medium">
            {navItems.map((item) => {
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer border ${
                    isActive
                      ? 'bg-[#121a24] border-[#223042] text-slate-100'
                      : 'bg-transparent border-transparent text-slate-400 hover:text-slate-100 hover:bg-[#0e141c]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Right: Regional Status + Admin Auth Action */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#0c1219] border border-[#1a2432] text-[10px] font-mono tracking-[0.12em] text-slate-300">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>ONTARIO · WINTER OPS</span>
          </div>

          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              title={isAdmin ? `Signed in as Admin (${user.email})` : `Signed in as ${user.email}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0c1219] hover:bg-[#141d29] text-slate-200 border border-[#1f2c3d] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{isAdmin ? 'Admin' : 'Account'}</span>
              <LogOut className="w-3.5 h-3.5 text-slate-400" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0c1219] hover:bg-[#141d29] text-slate-200 border border-[#1f2c3d] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Admin Sign In</span>
              <LogIn className="w-3.5 h-3.5 text-[#ffb32c]" />
            </button>
          )}
        </div>
      </div>

      {/* Mobile Nav Bar */}
      <nav className="flex md:hidden items-center justify-between px-4 pb-2 gap-2 overflow-x-auto border-t border-[#121923]">
        {navItems.map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              className={`py-1.5 px-2.5 text-xs font-medium whitespace-nowrap shrink-0 rounded ${
                isActive ? 'bg-[#121a24] text-[#ffb32c]' : 'text-slate-400'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
};
