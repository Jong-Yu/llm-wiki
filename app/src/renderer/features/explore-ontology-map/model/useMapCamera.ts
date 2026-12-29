import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import type {
  DOMAttributes,
  FocusEvent,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
  RefObject,
} from 'react';

/** fit이면 창 크기에 맞춰 배율·위치를 계산하고, 아니면 사용자가 정한 값을 씁니다. */
export type MapView = { x: number; y: number; zoom: number; fit: boolean };
type Point = { x: number; y: number };

const fitted: MapView = { x: 0, y: 0, zoom: 1, fit: true };
const maxFitZoom = 1.1;
const minZoom = 0.1;
const maxZoom = 2;

type MapCameraOptions = {
  initial: MapView | undefined;
  /** 그린 지도의 크기입니다. */
  width: number;
  height: number;
  /** 있으면 이 점을, 없으면 지도 가운데를 화면 가운데의 기준으로 씁니다. */
  anchor: Point | null;
  /** 오른쪽 상세가 겹쳐 가리는 폭입니다. */
  coveredRight: number;
  /** 화면에 다 들어오지 않아도 카드를 읽을 수 있는 배율을 지킵니다. */
  readable: boolean;
};
type MapCamera = {
  view: MapView;
  zoom: number;
  position: Point;
  viewport: RefObject<HTMLDivElement | null>;
  isPanning: boolean;
  /** 화면에 다시 맞춥니다. */
  fit: () => void;
  /** 지금 배율로 위치만 정합니다. */
  place: (x: number, y: number) => void;
  changeZoom: (next: number) => void;
  /** 지도 이동 영역에 거는 끌기·키보드 동작입니다. */
  surface: Pick<
    DOMAttributes<HTMLDivElement>,
    | 'onMouseDown'
    | 'onPointerDown'
    | 'onPointerMove'
    | 'onPointerUp'
    | 'onPointerCancel'
    | 'onLostPointerCapture'
    | 'onKeyDown'
    | 'onFocusCapture'
  >;
};

/** 지도의 배율·위치와 끌기·스크롤·키보드 이동을 맡습니다. 직접 정한 배율은 창 크기가 바뀌어도 유지합니다. */
export function useMapCamera({
  initial,
  width,
  height,
  anchor,
  coveredRight,
  readable,
}: MapCameraOptions): MapCamera {
  const [view, setView] = useState<MapView>(initial ?? fitted);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<(Point & { view: MapView }) | null>(null);
  const zoom = view.fit
    ? Math.min(
        maxFitZoom,
        Math.max(
          readable ? 0.9 : minZoom,
          Math.min(
            (size.width - coveredRight - 24) / Math.max(1, width),
            (size.height - 24) / Math.max(1, height),
          ),
        ),
      )
    : view.zoom;
  const position: Point = !view.fit
    ? view
    : anchor
      ? {
          x: (anchor.x - width / 2) * zoom - coveredRight / 2,
          y: (anchor.y - height / 2) * zoom,
        }
      : {
          // 보이는 폭보다 넓으면 왼쪽 첫 열부터 보이게 둡니다(넘친 오른쪽은 끌어서 봅니다).
          x:
            -coveredRight / 2 +
            (readable
              ? Math.max(
                  0,
                  (width * zoom - (size.width - coveredRight - 32)) / 2,
                )
              : 0),
          y: 0,
        };
  const fit = useCallback((): void => setView(fitted), []);
  function place(x: number, y: number): void {
    setView({ x, y, zoom, fit: false });
  }

  useEffect((): (() => void) => {
    const element = viewport.current;
    if (!element) return (): void => {};
    const observer = new ResizeObserver(
      (entries: ResizeObserverEntry[]): void => {
        const rect = entries[0]?.contentRect;
        if (rect) setSize({ width: rect.width, height: rect.height });
      },
    );
    observer.observe(element);
    return (): void => observer.disconnect();
  }, []);

  /** 배율 변경을 명시하면 자동 맞춤을 해제하여 후속 resize에 끌려가지 않게 합니다. */
  function changeZoom(next: number): void {
    const nextZoom = Math.min(maxZoom, Math.max(minZoom, next));
    setView((current: MapView): MapView => ({
      x: current.fit ? position.x : current.x,
      y: current.fit ? position.y : current.y,
      zoom: nextZoom,
      fit: false,
    }));
  }

  /** 트랙패드 두 손가락 스크롤은 이동, 핀치(ctrlKey)와 ⌘/Ctrl 스크롤은 마우스 위치 중심의 확대·축소입니다. */
  const handleWheel = useEffectEvent((event: WheelEvent): void => {
    // 비수동 리스너에서 막아 핀치가 앱 화면 확대로 번지지 않게 합니다.
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const frame = viewport.current?.getBoundingClientRect();
      if (!frame) return;
      const cursorX = event.clientX - frame.left - frame.width / 2;
      const cursorY = event.clientY - frame.top - frame.height / 2;
      const nextZoom = Math.min(
        maxZoom,
        Math.max(minZoom, zoom * Math.exp(-event.deltaY * 0.01)),
      );
      setView((current: MapView): MapView => {
        const baseZoom = current.fit ? zoom : current.zoom;
        const baseX = current.fit ? position.x : current.x;
        const baseY = current.fit ? position.y : current.y;
        const ratio = nextZoom / baseZoom;
        return {
          x: cursorX - (cursorX - baseX) * ratio,
          y: cursorY - (cursorY - baseY) * ratio,
          zoom: nextZoom,
          fit: false,
        };
      });
      return;
    }
    setView((current: MapView): MapView => ({
      x: (current.fit ? position.x : current.x) - event.deltaX,
      y: (current.fit ? position.y : current.y) - event.deltaY,
      zoom: current.fit ? zoom : current.zoom,
      fit: false,
    }));
  });
  useEffect((): (() => void) => {
    const element = viewport.current;
    if (!element) return (): void => {};
    const listener = (event: WheelEvent): void => handleWheel(event);
    element.addEventListener('wheel', listener, { passive: false });
    return (): void => element.removeEventListener('wheel', listener);
  }, []);

  /** 카드·관계 이름·관계선을 누르는 동작은 이동으로 보지 않습니다. */
  function isControl(target: EventTarget): boolean {
    return target instanceof Element && !!target.closest('button, [data-hit]');
  }

  /** 빈 곳을 끌 때만 글자 선택을 막고 이미 잡힌 선택도 지웁니다. */
  function preventSelection(event: MouseEvent<HTMLDivElement>): void {
    if (event.button !== 0 || isControl(event.target)) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    event.currentTarget.focus({ preventScroll: true });
  }

  /** 버튼을 제외한 빈 그래프에서만 포인터 이동을 시작합니다. */
  function startPan(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || isControl(event.target)) return;
    const current = { ...position, zoom, fit: false };
    drag.current = { x: event.clientX, y: event.clientY, view: current };
    setView(current);
    setIsPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  /** 포인터 캡처로 캔버스 밖 드래그도 같은 이동 수명에서 마칩니다. */
  function movePan(event: PointerEvent<HTMLDivElement>): void {
    const start = drag.current;
    if (start)
      setView({
        ...start.view,
        x: start.view.x + event.clientX - start.x,
        y: start.view.y + event.clientY - start.y,
      });
  }

  /** 취소와 포인터 해제 모두 이동 상태를 정리합니다. */
  function stopPan(): void {
    drag.current = null;
    setIsPanning(false);
  }

  /** 키보드 사용자는 캔버스를 포커스하고 방향키로 같은 표시 이동을 수행합니다. */
  function moveByKeyboard(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.target !== event.currentTarget) return;
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [40, 0],
      ArrowRight: [-40, 0],
      ArrowUp: [0, 40],
      ArrowDown: [0, -40],
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    setView((current: MapView): MapView => ({
      x: (current.fit ? position.x : current.x) + offset[0],
      y: (current.fit ? position.y : current.y) + offset[1],
      zoom,
      fit: false,
    }));
  }

  /** 지도 밖 노드에 키보드 초점이 가면 배율을 유지한 채 해당 노드를 보이는 곳으로 이동합니다. */
  function revealFocusedControl(event: FocusEvent<HTMLDivElement>): void {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const frame = event.currentTarget.getBoundingClientRect();
    const target = event.target.getBoundingClientRect();
    const margin = 8;
    const dx =
      target.left < frame.left + margin
        ? frame.left + margin - target.left
        : target.right > frame.right - margin
          ? frame.right - margin - target.right
          : 0;
    const dy =
      target.top < frame.top + margin
        ? frame.top + margin - target.top
        : target.bottom > frame.bottom - margin
          ? frame.bottom - margin - target.bottom
          : 0;
    if (dx || dy) place(position.x + dx, position.y + dy);
  }

  return {
    view,
    zoom,
    position,
    viewport,
    isPanning,
    fit,
    place,
    changeZoom,
    surface: {
      onMouseDown: preventSelection,
      onPointerDown: startPan,
      onPointerMove: movePan,
      onPointerUp: stopPan,
      onPointerCancel: stopPan,
      onLostPointerCapture: stopPan,
      onKeyDown: moveByKeyboard,
      onFocusCapture: revealFocusedControl,
    },
  };
}
