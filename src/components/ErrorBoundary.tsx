import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Contains a crash to one panel instead of blanking the whole planner. */
export default class ErrorBoundary extends Component<{ label: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.label}]`, error, info.componentStack);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="m-3 rounded border border-red-800 bg-red-950/40 p-3 text-xs text-red-200">
        <div className="font-semibold">{this.props.label} hit an error</div>
        <div className="mt-1 font-mono text-[11px] text-red-300">{this.state.error.message}</div>
        <button type="button" className="mt-2 rounded bg-red-900 px-2 py-1 text-white hover:bg-red-800" onClick={() => this.setState({ error: null })}>
          Retry
        </button>
      </div>
    );
  }
}
