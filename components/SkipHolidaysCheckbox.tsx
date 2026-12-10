import React from 'react';

interface Props {
  checked: boolean;
  onChange: (value: boolean) => void;
  className?: string;
}

/** "Pular feriado" do cadastro de contrato (v57b). O padrão (marcado, menos no bullet) vem de utils/holidays. */
const SkipHolidaysCheckbox: React.FC<Props> = ({ checked, onChange, className = '' }) => (
  <label className={`flex items-start gap-2 cursor-pointer ${className}`} data-testid="skip-holidays">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 rounded accent-teal-500"
    />
    <span className="text-xs text-[color:var(--text-secondary)]">
      <strong className="text-[color:var(--text-primary)]">Pular feriado</strong>
      <span className="block text-[color:var(--text-muted)]">Quando você confirmar um feriado, a parcela desse dia passa para o próximo dia de cobrança.</span>
    </span>
  </label>
);

export default SkipHolidaysCheckbox;
