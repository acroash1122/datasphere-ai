import Icon from './Icon';

// Shared presentation for the existing authentication routes. No session logic.
export default function AuthFrame({ children }) {
  return <main className="auth-page">
    <div className="auth-layout">
      <aside className="auth-intro" aria-label="About DataSphere AI">
        <div className="flex items-center gap-3 mb-12"><span className="brand-mark"><Icon name="database" size={21} /></span><span className="text-base font-semibold tracking-tight">DataSphere AI</span></div>
        <p className="eyebrow text-primary-300 mb-4">Understand your data</p>
        <h2 className="text-[40px] leading-[1.15] font-semibold tracking-tight mb-5">From a question<br />to a clear answer.</h2>
        <p className="text-sm text-muted leading-7 mb-8 max-w-sm">A focused workspace for exploring your databases, asking business questions, and returning to useful insights.</p>
        <div className="max-w-sm">
          <div className="auth-feature"><Icon name="database" size={18} className="text-primary-300 mt-1" /><div><p className="text-sm font-medium">Start with your data</p><p className="text-xs text-muted mt-1">Connect PostgreSQL or MongoDB and explore its schema.</p></div></div>
          <div className="auth-feature"><Icon name="chat" size={18} className="text-primary-300 mt-1" /><div><p className="text-sm font-medium">Ask in your own words</p><p className="text-xs text-muted mt-1">Explore answers as charts and tables.</p></div></div>
          <div className="auth-feature"><Icon name="shield" size={18} className="text-primary-300 mt-1" /><div><p className="text-sm font-medium">Keep the details in reach</p><p className="text-xs text-muted mt-1">Review query details and validation when needed.</p></div></div>
        </div>
      </aside>
      <div className="auth-panel">
        <div className="auth-mobile-brand"><span className="brand-mark"><Icon name="database" size={20} /></span>DataSphere AI</div>
        {children}
      </div>
    </div>
  </main>;
}
