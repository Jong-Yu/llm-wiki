// 화면에 실제로 보이는 디자인 요소(단추·입력칸·배지·안내 상자 등)의 계산된 모양을 모읍니다.
// CATALOG_ELEMENTS=1이면 capture.mjs·harness.mjs가 캡처마다 `<ID>.elements.json`을 함께 남깁니다.
// page.evaluate로 그대로 넘기므로 바깥 변수를 쓰지 않습니다.
export function collectElements() {
  const viewport = { width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
  const theme = document.querySelector('[data-wiki-theme]')?.getAttribute('data-wiki-theme') ?? 'light';
  const items = [];
  const typography = new Map();
  const colors = new Map();
  const done = new WeakSet();

  const classOf = (element) => {
    const value = element.getAttribute?.('class') ?? '';
    return value.split(/\s+/).filter(Boolean);
  };
  const transparent = (value) => value === 'rgba(0, 0, 0, 0)' || value === 'transparent';
  /** 넘침을 자르는 조상과 겹치는 부분만 보이는 영역으로 봅니다. */
  const visibleRect = (element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    let left = Math.max(rect.left, 0);
    let top = Math.max(rect.top, 0);
    let right = Math.min(rect.right, innerWidth);
    let bottom = Math.min(rect.bottom, innerHeight);
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const box = parent.getBoundingClientRect();
      left = Math.max(left, box.left);
      top = Math.max(top, box.top);
      right = Math.min(right, box.right);
      bottom = Math.min(bottom, box.bottom);
    }
    if (right - left < 1 || bottom - top < 1) return null;
    if ((right - left) * (bottom - top) < rect.width * rect.height * 0.5) return null;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    if (!hit || !(hit === element || element.contains(hit) || hit.contains(element))) return null;
    return { x: Math.round(left), y: Math.round(top), w: Math.round(right - left), h: Math.round(bottom - top) };
  };
  const shown = (element) =>
    element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
  const directText = (element) =>
    [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  const textOf = (element) => (element.innerText ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
  const icons = (element) => {
    const svgs = [...element.querySelectorAll('svg')].filter((svg) => svg.getBoundingClientRect().width > 0);
    if (svgs.length === 0) return null;
    const box = svgs[0].getBoundingClientRect();
    return { count: svgs.length, size: Math.round(box.width), stroke: svgs[0].getAttribute('stroke-width') ?? '' };
  };
  const look = (element) => {
    const s = getComputedStyle(element);
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const widths = sides.map((side) => parseFloat(s[`border${side}Width`]) || 0);
    const borderColors = sides.map((side) => s[`border${side}Color`]);
    return {
      bg: s.backgroundColor,
      bgImage: s.backgroundImage === 'none' ? '' : s.backgroundImage.slice(0, 60),
      color: s.color,
      bw: widths.join(' '),
      bc: widths.map((width, index) => (width > 0 ? borderColors[index] : '')).join('|'),
      bs: s.borderTopStyle,
      radius: s.borderTopLeftRadius,
      pad: `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`,
      fs: s.fontSize,
      fw: s.fontWeight,
      lh: s.lineHeight,
      mono: /mono|consol|menlo/i.test(s.fontFamily),
      shadow: s.boxShadow === 'none' ? '' : s.boxShadow,
      underline: s.textDecorationLine.includes('underline'),
      opacity: s.opacity,
      display: s.display,
      cursor: s.cursor,
      transform: s.textTransform,
      letter: s.letterSpacing,
    };
  };
  /** 요소 자신이나 가까운 조상의 CSS 모듈 이름으로 어느 화면 부품에서 왔는지 남깁니다. */
  const origin = (element) => {
    const own = classOf(element).filter((name) => /^_.+_[a-z0-9]{5}_\d+$/.test(name));
    const ancestors = [];
    for (let parent = element.parentElement; parent && ancestors.length < 3; parent = parent.parentElement) {
      const names = classOf(parent).filter((name) => /^_.+_[a-z0-9]{5}_\d+$/.test(name));
      if (names.length) ancestors.push(names[0]);
    }
    return { own, ancestors };
  };
  const landmark = (element) => {
    const area = element.closest('nav,header,aside,footer,main,[role=dialog],dialog,[role=menu],[role=status],[role=alert]');
    if (!area) return '';
    const label = area.getAttribute('aria-label') ?? '';
    return `${area.tagName.toLowerCase()}${area.getAttribute('role') ? `[${area.getAttribute('role')}]` : ''}${label ? `:${label.slice(0, 30)}` : ''}`;
  };
  const push = (element, kind, extra = {}) => {
    if (done.has(element) || !shown(element)) return;
    const box = visibleRect(element);
    if (!box) return;
    done.add(element);
    items.push({
      kind,
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute('role') ?? '',
      type: element.getAttribute('type') ?? '',
      text: textOf(element).slice(0, 60),
      label: (element.getAttribute('aria-label') ?? element.getAttribute('title') ?? '').slice(0, 60),
      disabled: element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true',
      // 클릭 뒤 마우스가 남은 요소·입력 중인 요소는 평소 모양과 따로 셉니다.
      hover: element.matches(':hover'),
      focus: element.matches(':focus'),
      selected: element.getAttribute('aria-selected') === 'true' || element.getAttribute('aria-current') !== null || element.getAttribute('aria-pressed') === 'true' || element.matches(':checked'),
      box,
      look: look(element),
      icon: icons(element),
      area: landmark(element),
      origin: origin(element),
      ...extra,
    });
  };
  const all = (selector) => [...document.querySelectorAll(selector)];
  const boxed = (element) => {
    const s = getComputedStyle(element);
    const border = ['Top', 'Right', 'Bottom', 'Left'].some((side) => (parseFloat(s[`border${side}Width`]) || 0) > 0);
    return border || !transparent(s.backgroundColor) || s.boxShadow !== 'none';
  };

  // 겉 요소를 먼저 잡고, 그 안의 작은 요소는 따로 잡습니다.
  all('dialog[open],[role=dialog],[role=alertdialog]').forEach((element) => push(element, 'dialog'));
  all('[role=menu],[role=listbox]').forEach((element) => push(element, 'menu'));
  all('[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option]').forEach((element) => push(element, 'menu-item'));
  all('[role=tooltip]').forEach((element) => push(element, 'tooltip'));
  all('[role=tablist]').forEach((element) => push(element, 'tablist'));
  all('[role=tab]').forEach((element) => push(element, 'tab'));
  all('[role=radiogroup]').forEach((element) => push(element, 'radiogroup'));
  all('input[type=checkbox]').forEach((element) => push(element, 'checkbox'));
  all('input[type=radio]').forEach((element) => push(element, 'radio'));
  all('[role=switch]').forEach((element) => push(element, 'switch'));
  all('input[type=range]').forEach((element) => push(element, 'slider'));
  all('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=button]):not([type=submit])').forEach((element) => push(element, 'input'));
  all('textarea').forEach((element) => push(element, 'textarea'));
  all('select,[role=combobox]').forEach((element) => push(element, 'select'));
  all('summary').forEach((element) => push(element, 'disclosure'));
  all('progress,[role=progressbar],meter').forEach((element) => push(element, 'progress'));
  all('button,[role=button],input[type=button],input[type=submit]').forEach((element) => {
    const text = textOf(element);
    push(element, text ? 'button' : 'icon-button');
  });
  all('a[href]').forEach((element) => {
    const s = getComputedStyle(element);
    const like = boxed(element) && (parseFloat(s.paddingLeft) || 0) >= 6;
    push(element, like ? 'button' : textOf(element) ? 'link' : 'icon-button', { link: true });
  });
  all('[role=alert],[role=status],[aria-live]').forEach((element) => {
    if (!textOf(element)) return;
    push(element, boxed(element) ? 'notice' : 'notice-plain');
  });
  all('h1,h2,h3,h4,h5,h6,[role=heading]').forEach((element) => push(element, 'heading'));
  all('table,[role=table],[role=grid],[role=treegrid]').forEach((element) => push(element, 'table'));
  all('hr,[role=separator]').forEach((element) => push(element, 'divider'));
  all('kbd').forEach((element) => push(element, 'kbd'));
  all('dl').forEach((element) => push(element, 'property-list'));
  all('[aria-busy=true]').forEach((element) => push(element, 'busy'));

  // 이름이나 모양으로만 알 수 있는 요소: 뼈대·빈 상태·안내 상자·배지·회전 표시·구분선.
  for (const element of all('body *')) {
    if (done.has(element) || element instanceof SVGElement) continue;
    const names = classOf(element).join(' ');
    if (/skeleton|shimmer/i.test(names)) { push(element, 'skeleton'); continue; }
    if (/(^|_)(empty|emptyState|blank)/i.test(names) && textOf(element)) { push(element, 'empty'); continue; }
    if (/spin|loader/i.test(names)) { push(element, 'spinner'); continue; }
    if (/(notice|alert|banner|callout|warning|errorBox|failure)/i.test(names) && boxed(element) && textOf(element)) { push(element, 'notice'); continue; }
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const s = getComputedStyle(element);
    if (rect.height <= 2 && rect.width >= 24 && (!transparent(s.backgroundColor) || parseFloat(s.borderTopWidth) > 0)) { push(element, 'divider'); continue; }
    // 크기부터 거른 뒤에만 글자를 읽어 큰 영역마다 전체 글을 다시 읽지 않습니다.
    if (
      rect.height >= 14 && rect.height <= 30 && rect.width <= 220 &&
      (parseFloat(s.borderTopLeftRadius) || 0) >= 2 && boxed(element) &&
      !element.querySelector('button,a,input,select,textarea') && !element.closest('button,a,[role=tab],[role=menuitem]')
    ) {
      const text = textOf(element);
      if (text && text.length <= 24) { push(element, 'badge'); continue; }
    }
    if (
      /^(div|section|article|li|aside|form|fieldset)$/i.test(element.tagName) && rect.width >= 160 && rect.height >= 40 &&
      boxed(element) && element.children.length >= 2 && (parseFloat(s.borderTopLeftRadius) || 0) > 0
    ) push(element, 'surface');
  }
  all('svg').forEach((svg) => {
    if (done.has(svg) || svg.closest('svg') !== svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width < 8 || rect.width > 40) return;
    push(svg, /animate-spin|spin/.test(classOf(svg).join(' ')) ? 'spinner' : 'icon');
  });

  // 글자 모양과 색은 장면마다 모아 개수만 남깁니다.
  for (const element of all('body *')) {
    if (element instanceof SVGElement) continue;
    const text = directText(element);
    if (!text) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.bottom < 0 || rect.top > innerHeight) continue;
    if (!shown(element)) continue;
    const s = getComputedStyle(element);
    const key = `${s.fontSize}|${s.fontWeight}|${s.lineHeight}|${s.color}|${/mono|consol|menlo/i.test(s.fontFamily) ? 'mono' : 'ui'}`;
    const entry = typography.get(key) ?? { count: 0, sample: text.slice(0, 40), box: null };
    entry.count += 1;
    if (!entry.box) entry.box = visibleRect(element);
    typography.set(key, entry);
  }
  for (const element of all('body *')) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.bottom < 0 || rect.top > innerHeight) continue;
    const s = getComputedStyle(element);
    const add = (role, value) => {
      if (!value || transparent(value)) return;
      const key = `${role}|${value}`;
      colors.set(key, (colors.get(key) ?? 0) + 1);
    };
    if (directText(element)) add('text', s.color);
    add('bg', s.backgroundColor);
    if ((parseFloat(s.borderTopWidth) || 0) > 0) add('border', s.borderTopColor);
    if ((parseFloat(s.borderLeftWidth) || 0) > 0 && s.borderLeftColor !== s.borderTopColor) add('border', s.borderLeftColor);
  }
  return {
    viewport,
    theme,
    items,
    typography: [...typography].map(([key, value]) => ({ key, ...value })),
    colors: [...colors].map(([key, count]) => ({ key, count })),
  };
}

/**
 * 층(@layer) 밖의 옛 화면 규칙이 같은 요소에 붙은 Tailwind 유틸리티를 덮는 곳을 찾습니다.
 * 층 밖 규칙은 특이도와 상관없이 층 안 규칙을 이기므로, 시안 클래스가 조용히 무시됩니다.
 */
export function collectLayerLeaks() {
  const utilities = new Map();
  const unlayered = [];
  const walk = (rules, layer) => {
    for (const rule of rules) {
      if (rule instanceof CSSLayerBlockRule) walk(rule.cssRules, rule.name || 'anon');
      else if (rule instanceof CSSImportRule) {
        try { walk(rule.styleSheet.cssRules, rule.layerName ?? layer); } catch { /* 다른 출처 */ }
      } else if (rule instanceof CSSContainerRule) {
        // 컨테이너 조건은 여기서 판정할 수 없어 뺍니다(좁은 배치는 확대 장면으로 따로 봅니다).
        continue;
      } else if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
        if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
        walk(rule.cssRules, layer);
      } else if (rule instanceof CSSStyleRule) {
        const props = [...rule.style];
        if (props.length === 0) continue;
        if (layer === 'utilities') {
          const match = /^\.((?:\\.|[^\s.:,[>+~#])+)/.exec(rule.selectorText);
          if (!match) continue;
          const name = match[1].replace(/\\(.)/g, '$1');
          const set = utilities.get(name) ?? new Set();
          props.forEach((p) => set.add(p));
          utilities.set(name, set);
        } else if (layer === null) unlayered.push({ selector: rule.selectorText, props: new Set(props) });
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try { walk(sheet.cssRules, null); } catch { /* 다른 출처 */ }
  }
  const leaks = new Map();
  for (const rule of unlayered) {
    let elements;
    try { elements = document.querySelectorAll(rule.selector); } catch { continue; }
    for (const element of elements) {
      if (!element.getClientRects().length) continue;
      for (const name of element.classList) {
        const props = utilities.get(name);
        // ‘!’ 유틸리티는 !important라 층 밖 일반 규칙을 이깁니다.
        if (!props || name.startsWith('!') || name.endsWith('!')) continue;
        const lost = [...props].filter((p) => rule.props.has(p));
        if (!lost.length) continue;
        const key = `${rule.selector} :: ${name}`;
        if (!leaks.has(key))
          leaks.set(key, {
            selector: rule.selector,
            utility: name,
            props: lost,
            element: `${element.tagName.toLowerCase()} "${(element.textContent || '').trim().slice(0, 30)}"`,
          });
      }
    }
  }
  return [...leaks.values()];
}
