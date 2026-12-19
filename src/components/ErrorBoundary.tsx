import React, { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error.message };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught application error:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#080d14] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-slate-900 border border-slate-800 rounded-lg p-6 space-y-4">
            <h1 className="text-lg font-semibold text-rose-400">Application Recovery Notice</h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              An unexpected data or permission error interrupted rendering. Reload the console or sign in again to continue.
            </p>
            <pre className="text-xs font-mono bg-slate-950 border border-slate-800 rounded p-3 overflow-x-auto text-slate-400">
              {this.state.errorMessage}
            </pre>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-medium bg-cyan-600 hover:bg-cyan-500 text-white rounded-md transition-colors"
            >
              Reload Console
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
