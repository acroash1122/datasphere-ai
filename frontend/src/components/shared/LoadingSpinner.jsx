export default function LoadingSpinner({ size = 'md', text = '' }) {
  const sizes = {
    sm: 'w-5 h-5',
    md: 'w-8 h-8',
    lg: 'w-12 h-12',
  };

  return (
    <div className="flex flex-col items-center justify-center gap-3" role="status" aria-live="polite">
      <div className={`${sizes[size]} border-2 border-dark-600 border-t-primary-500
                       rounded-full animate-spin`} aria-hidden="true" />
      {text && <p className="text-sm text-dark-400 animate-pulse">{text}</p>}
      {!text && <span className="sr-only">Loading...</span>}
    </div>
  );
}
