import Modal from './Modal';
import DismissibleAlert from './DismissibleAlert';

// Destructive-action confirmation built on Modal.
export default function ConfirmDialog({
  open = true, title = 'Are you sure?', message, confirmLabel = 'Delete',
  busy = false, error = '', onConfirm, onCancel,
}) {
  return (
    <Modal open={open} title={title} onClose={onCancel} busy={busy} width="max-w-md"
      footer={<>
        <button type="button" onClick={onCancel} disabled={busy} className="btn-secondary">Cancel</button>
        <button type="button" onClick={onConfirm} disabled={busy}
          className="bg-red-600 hover:bg-red-700 text-white font-medium px-6 py-2.5 rounded-xl
                     transition-all disabled:opacity-50">
          {busy ? 'Working...' : confirmLabel}
        </button>
      </>}>
      {message && <p className="text-sm text-dark-300">{message}</p>}
      {error && (
        <DismissibleAlert resetKey={error} className="mt-4 bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3">
          {error}
        </DismissibleAlert>
      )}
    </Modal>
  );
}
