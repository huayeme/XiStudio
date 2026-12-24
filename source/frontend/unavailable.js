import { showToast } from '../interface/components/index.js';

export function unavailable() {
  showToast('尚未连接后端服务');
}
