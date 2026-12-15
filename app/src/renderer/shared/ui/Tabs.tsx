import type { JSX, ReactNode } from 'react';
import {
  Tabs as KitTabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from './kit/Tabs';

export type TabItem = {
  id: string;
  label: ReactNode;
  content: ReactNode;
  disabled?: boolean;
};

export type TabsProps = {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  items: readonly TabItem[];
  className?: string;
  activationMode?: 'manual' | 'automatic';
};

/**
 * 옛 목록형 탭 이름을 시안 공통 탭(kit, 밑줄형)으로 옮깁니다.
 * 선택은 호출자가 소유하며 숨긴 패널도 유지해 입력·초안의 수명을 보존합니다.
 */
export function Tabs({
  label,
  value,
  onValueChange,
  items,
  className,
  activationMode = 'manual',
}: TabsProps): JSX.Element {
  return (
    <KitTabs
      value={value}
      onValueChange={onValueChange}
      activationMode={activationMode}
      className={['flex min-h-0 min-w-0 flex-col', className]
        .filter(Boolean)
        .join(' ')}
    >
      <TabsList aria-label={label}>
        {items.map((item: TabItem): JSX.Element => (
          <TabsTrigger
            key={item.id}
            value={item.id}
            disabled={item.disabled}
            // Radix는 마우스 누름에서 고릅니다. 보조기기·스크립트의 click만으로도 고르게 합니다.
            onClick={(): void => {
              if (item.id !== value) onValueChange(item.id);
            }}
          >
            {item.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {items.map((item: TabItem): JSX.Element => (
        <TabsContent
          key={item.id}
          value={item.id}
          forceMount
          hidden={item.id !== value}
          className="min-h-0 min-w-0"
        >
          {item.content}
        </TabsContent>
      ))}
    </KitTabs>
  );
}
