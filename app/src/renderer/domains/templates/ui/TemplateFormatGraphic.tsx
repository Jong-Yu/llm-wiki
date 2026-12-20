import type { JSX } from 'react';
type TemplateFormatGraphicProps = { format: string };
/** 첫 장 이미지가 없는 목록용 형식 아이콘입니다. 실제 문서 본문을 흉내 낸 문구를 넣지 않습니다. */
export function TemplateFormatGraphic({
  format,
}: TemplateFormatGraphicProps): JSX.Element {
  const sheet = ['XLSX', 'XLS', 'CSV'].includes(format);
  const slides = ['PPTX', 'PPT'].includes(format);
  return (
    <svg
      viewBox="0 0 180 132"
      aria-hidden="true"
      className="block h-full w-full text-muted-foreground"
    >
      <title>{format} 형식 아이콘</title>
      {sheet ? (
        <g fill="currentColor" opacity=".18">
          {Array.from(
            { length: 6 },
            (_: unknown, index: number): JSX.Element => (
              <rect
                key={index}
                x="9"
                width="162"
                y={9 + 20 * index}
                height="12"
                rx="2"
              />
            ),
          )}
          <path d="M58 9V121M128 9V121" stroke="currentColor" />
        </g>
      ) : slides ? (
        <g fill="currentColor">
          <rect
            x="15"
            y="54"
            width="108"
            height="8"
            rx="4"
            className="text-foreground"
            opacity=".74"
          />
          <rect x="15" y="69" width="65" height="4" rx="2" opacity=".48" />
        </g>
      ) : (
        <g fill="currentColor">
          <rect
            x="12"
            y="13"
            width="108"
            height="8"
            rx="4"
            className="text-foreground"
            opacity=".64"
          />
          <rect
            x="12"
            y="27"
            width="63"
            height="3"
            rx="1.5"
            className="text-primary"
            opacity=".46"
          />
          {[147, 129, 111, 154, 122].map(
            (width: number, index: number): JSX.Element => (
              <rect
                key={index}
                x="12"
                y={39 + index * 12}
                width={width}
                height="4"
                rx="2"
                opacity=".29"
              />
            ),
          )}
        </g>
      )}
    </svg>
  );
}
