import React from 'react';

// Last line of defence: a rendering error in any page must never leave the user with a blank screen.
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // eslint-disable-next-line no-console
    console.error('BLUEPRINT rendering error', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="fatal-error" role="alert">
        <h1>Something went wrong</h1>
        <p>
          This page could not be displayed. No transaction was sent. Your saved drafts and activity history
          are stored in this browser and were not changed.
        </p>
        <button className="button button-primary" type="button" onClick={() => window.location.reload()}>
          Reload the Application
        </button>
      </div>
    );
  }
}
