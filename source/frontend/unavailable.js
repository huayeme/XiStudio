import { i18n } from '../interface/i18n/index.js';
import { showToast } from '../interface/components/index.js';

export function unavailable() {
  showToast(i18n.custom.unavailable);
}
