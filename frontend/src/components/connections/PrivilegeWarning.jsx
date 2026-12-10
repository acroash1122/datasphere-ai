import Icon from '../shared/Icon';
import Notice from '../shared/Notice';
import DismissibleAlert from '../shared/DismissibleAlert';
// Amber banner shown when the stored DB role can INSERT/UPDATE/DELETE
// (privilege_warning from the backend's read-only check, plan 1.4).

export const PRIVILEGE_WARNING_TEXT =
  'This user can modify data — use a read-only role such as datasphere_ro';

export default function PrivilegeWarning({ detail, className = '', onClose }) {
  const Container = onClose ? Notice : DismissibleAlert;
  return (
    <Container {...(onClose ? { onClose, duration: 10000 } : { resetKey: detail })}
         className={`bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs rounded-xl px-3 py-2.5 ${className}`}
         role="alert" data-testid="privilege-warning">
      <p className="font-semibold text-amber-400 flex items-center gap-1.5">
        <Icon name="warning" size={16} />{PRIVILEGE_WARNING_TEXT}
      </p>
      {detail && detail !== PRIVILEGE_WARNING_TEXT && <p className="mt-1 text-amber-300/80">{detail}</p>}
      <p className="mt-1 text-amber-300/60">
        Queries still run inside a read-only transaction, but a SELECT-only role is the second safety layer.
      </p>
    </Container>
  );
}
