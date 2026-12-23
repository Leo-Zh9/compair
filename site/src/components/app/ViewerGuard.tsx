import { Component, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  retry: string; // another value tries once more
  onFail: (failed: boolean) => void;
};

// Some browsers refuse a context, and some privacy settings make the request itself throw.
function refused(error: Error) {
  if (/Error creating WebGL/.test(error.message)) return true;
  try {
    return !document.createElement("canvas").getContext("webgl2");
  } catch {
    return true;
  }
}

// Without WebGL the renderer throws, and React would take the whole review off the page.
export class ViewerGuard extends Component<Props, { error?: Error; refused?: boolean }> {
  state: { error?: Error; refused?: boolean } = {};
  static getDerivedStateFromError(error: Error) {
    return { error, refused: refused(error) };
  }
  componentDidCatch() {
    this.props.onFail(true);
  }
  componentDidUpdate(previous: Props) {
    if (!this.state.error || previous.retry === this.props.retry) return;
    this.setState({ error: undefined });
    this.props.onFail(false);
  }
  componentWillUnmount() {
    if (this.state.error) this.props.onFail(false);
  }
  render() {
    const { error, refused } = this.state;
    if (error && !refused) throw error; // any other fault is not the browser's
    return error ? null : this.props.children;
  }
}
