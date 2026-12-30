import '../shared/js-yaml';
import type { WikiBridge } from '@contracts/app.contract';
import type { OfficeViewer } from '@contracts/officeViewer.contract';

declare global {
  interface Window {
    readonly wiki?: WikiBridge;
    /** 문서만 그리는 숨은 창(office-viewer)에만 있습니다. */
    officeViewer?: OfficeViewer;
  }
}
