import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import type { FirestoreErrorInfo } from '../firebase';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  details: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
    details: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let message = 'Something went wrong while loading VyaparVoice.';
    let details = error.message || '';

    try {
      const parsed = JSON.parse(error.message) as Partial<FirestoreErrorInfo>;
      if (parsed && typeof parsed.error === 'string' && parsed.operationType) {
        if (parsed.error.toLowerCase().includes('quota exceeded')) {
          message =
            'Daily Firestore quota reached. Please try again tomorrow or upgrade the Firebase plan.';
        } else if (parsed.error.toLowerCase().includes('permission')) {
          message = `Database permission denied during ${parsed.operationType} (${parsed.path || 'unknown path'}).`;
        } else {
          message = parsed.error;
        }
        details = `${parsed.operationType.toUpperCase()} ${parsed.path || ''}`.trim();
      }
    } catch {
      // Plain error message
    }

    return {
      hasError: true,
      message,
      details,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('VyaparVoice ErrorBoundary caught:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F4F7FA] dark:bg-slate-950 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center space-y-4 shadow-xs">
            <div className="w-12 h-12 rounded-2xl bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Application Error
              </h1>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {this.state.message}
              </p>
              {this.state.details && (
                <p className="text-[11px] font-mono text-slate-400 dark:text-slate-500 break-all">
                  {this.state.details}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] px-5 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold inline-flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-4 h-4" />
              Reload VyaparVoice
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
