// Numbers of the metrics page as text. A rate, time or cost over nothing is "No data yet", never 0% or NaN.
import { spanOf } from './words.ts';

export const NO_DATA = 'No data yet';
const known = (v: number | null): v is number => v !== null && Number.isFinite(v);

export const rateText = (pct: number | null): string => (known(pct) ? `${pct}%` : NO_DATA);
export const spanText = (minutes: number | null): string => (known(minutes) ? spanOf(Math.round(minutes)) : NO_DATA);
export const rupeesText = (inr: number | null): string => (known(inr) ? `₹${inr.toFixed(2)}` : NO_DATA);
