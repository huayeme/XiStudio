import { i18n } from '../../interface/i18n/index.js';
import {
  showCopyFeedback,
  showToast,
} from '../../interface/components/index.js';
export async function copyText(text, { button, message }) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return showToast(i18n.errors.copyFailed, 'error');
  }
  if (button) showCopyFeedback(button);
  else showToast(message, 'success');
}
