import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';
import { App } from './app/App';
// 시안과 같은 글꼴(Pretendard)을 앱에 넣어 인터넷 없이도 같은 글자로 보이게 합니다.
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import './shared/theme/tokens.css';
import './shared/theme/ui.css';
import './shared/theme/controls.scss';

// 실제로 사용하는 라우터와 StrictMode만 조립해 renderer를 시작합니다.
const root = document.getElementById('root');
if (!root) throw new Error('앱을 표시할 영역이 없습니다.');

createRoot(root).render(
  <StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </StrictMode>,
);
