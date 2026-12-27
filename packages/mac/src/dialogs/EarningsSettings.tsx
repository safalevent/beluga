import { useCurrencyChoice } from '../lib/earnings.js';
import { Row, Select } from './settings-controls.js';

/** "Show earnings in": the one currency every earnings total is added up in. */
export function CurrencySelect({ id, size, className }: { id?: string; size?: 'regular' | 'small'; className?: string }) {
  const choice = useCurrencyChoice();
  return <Select id={id} className={className} label="Show earnings in" value={choice.value} options={choice.options} onChange={choice.onChange} size={size} searchPlaceholder="Search currencies" />;
}

/** Settings › General › Show earnings in. */
export function EarningsRow() {
  return (
    <Row label="Show earnings in" detail="Totals from Stripe and RevenueCat.">
      <CurrencySelect />
    </Row>
  );
}
