import { useState } from 'react';
import type { JSX } from 'react';
import { ArrowRightIcon, CheckIcon, RotateCcwIcon } from 'lucide-react';
import { useNavigate } from 'react-router';
import { cn } from '@renderer/shared/lib/cn';
import { Button } from '@renderer/shared/ui/kit';
import { guideScenes } from '../model/guideScenes';
import type { GuideProgress, GuideScene } from '../model/guideScenes';

type GuideChecklistProps = {
  progress: GuideProgress;
  onToggle: (id: string, done: boolean) => void;
};

function sceneNumber(index: number): string {
  return String(index + 1).padStart(2, '0');
}

/** 사용자 가이드 ‘따라 하기’(시안 GD) — 12장면 목록과 고른 장면의 바로 해 보기입니다. */
export function GuideChecklist({
  progress,
  onToggle,
}: GuideChecklistProps): JSX.Element {
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<number | null>(null);
  const index = chosen ?? progress.next ?? guideScenes.length - 1;
  const scene: GuideScene = guideScenes[index];
  const state = progress.states[index];
  const percent = Math.round((progress.doneCount / guideScenes.length) * 100);
  return (
    <div className="grid gap-4" data-guide-checklist>
      <div className="flex items-center gap-3">
        <span className="ml-auto text-sm text-muted-foreground tabular-nums">
          {progress.doneCount} / {guideScenes.length} 끝냄
        </span>
        <div
          role="progressbar"
          aria-label="따라 하기 진행"
          aria-valuemin={0}
          aria-valuemax={guideScenes.length}
          aria-valuenow={progress.doneCount}
          className="h-2 w-40 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
      <div className="grid gap-6 md:grid-cols-[300px_minmax(0,1fr)]">
        <ol
          aria-label="따라 하기 장면"
          className="m-0 grid list-none content-start gap-1 p-0"
        >
          {guideScenes.map(
            (item: GuideScene, position: number): JSX.Element => {
              const itemState = progress.states[position];
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    data-guide-scene={item.id}
                    data-state={itemState}
                    aria-current={position === index ? 'step' : undefined}
                    onClick={(): void => setChosen(position)}
                    className={cn(
                      'focus-ring flex w-full cursor-pointer items-center gap-3 rounded-md border-0 bg-transparent px-3 py-2 text-left text-sm text-foreground hover:bg-accent',
                      itemState === 'next' &&
                        'bg-primary-soft font-medium text-primary',
                      position === index && itemState !== 'next' && 'bg-accent',
                    )}
                  >
                    {itemState === 'done' ? (
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-success text-white">
                        <CheckIcon className="size-3" />
                      </span>
                    ) : (
                      <span
                        className={cn(
                          'flex size-5 shrink-0 items-center justify-center rounded-full border text-xs',
                          itemState === 'next' && 'border-primary',
                        )}
                      >
                        {position + 1}
                      </span>
                    )}
                    <span
                      className={cn(
                        'flex-1',
                        itemState === 'done' &&
                          'text-muted-foreground line-through',
                      )}
                    >
                      {item.title}
                    </span>
                    {itemState === 'done' ? (
                      <span className="text-xs text-muted-foreground">
                        {item.auto ? '앱이 확인' : '직접 체크'}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            },
          )}
        </ol>
        <section
          aria-label="고른 장면"
          className="grid content-start gap-3 rounded-xl border p-5"
        >
          <span className="text-xs text-muted-foreground">
            {state === 'done'
              ? '끝낸 장면'
              : state === 'next'
                ? '다음 할 것'
                : '남은 장면'}{' '}
            · {sceneNumber(index)}
          </span>
          <h2 className="m-0 text-lg font-semibold">{scene.title}</h2>
          <p className="m-0 text-sm text-muted-foreground">{scene.lead}</p>
          {scene.auto ? (
            <p className="m-0 text-sm text-muted-foreground">
              {state === 'done'
                ? scene.auto === 'server'
                  ? '서버에 로그인되어 있어 앱이 끝낸 것으로 확인했습니다.'
                  : 'AI가 연결되어 있어 앱이 끝낸 것으로 확인했습니다.'
                : '연결되면 앱이 스스로 확인해 체크합니다.'}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant={state === 'done' ? 'outline' : 'default'}
              onClick={(): void => void navigate(scene.route)}
            >
              {scene.routeLabel}
              <ArrowRightIcon />
            </Button>
            {scene.auto ? null : state === 'done' ? (
              <Button
                variant="ghost"
                className="ml-auto"
                onClick={(): void => onToggle(scene.id, false)}
              >
                <RotateCcwIcon />
                체크 지우기
              </Button>
            ) : (
              <Button
                variant="outline"
                className="ml-auto"
                onClick={(): void => {
                  onToggle(scene.id, true);
                  setChosen(null);
                }}
              >
                <CheckIcon />
                했어요
              </Button>
            )}
          </div>
        </section>
      </div>
      <p className="m-0 text-xs text-muted-foreground">
        체크한 기록은 이 PC에만 남습니다.
      </p>
    </div>
  );
}
