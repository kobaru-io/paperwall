'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// -- Types ---

export type AccountOption = 'none' | 'free';

interface AccountChoiceProps {
  readonly value: AccountOption;
  readonly onChange: (value: AccountOption) => void;
}

// -- Constants ---

const SIGN_UP_URL = 'https://console.kobaru.io/sign-up?from=paperwall';

const OPTIONS: readonly AccountOption[] = ['none', 'free'];

// -- Component ---

export default function AccountChoice({ value, onChange }: AccountChoiceProps) {
  const t = useTranslations('setup');
  const freeRef = useRef<HTMLInputElement>(null);

  // A click before hydration checks the radio without telling React, and clicking it again fires no change.
  useEffect(() => {
    if (freeRef.current?.checked) onChange('free');
  }, [onChange]);

  return (
    <>
      <fieldset className="mb-8">
        <legend className="mb-2 font-bold">{t('accountLabel')}</legend>
        <div className="flex max-w-xl">
          {OPTIONS.map((option) => (
            <label
              key={option}
              className={cn(
                'flex flex-1 cursor-pointer items-center justify-center border-2 border-[var(--border)] px-3 py-3 text-center text-sm font-bold',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--ring)]',
                option === 'none' && 'border-r-0',
                value === option
                  ? 'bg-[var(--primary)] text-[var(--primary-foreground)] forced-colors:border-4'
                  : 'bg-[var(--card)] hover:bg-[var(--muted)]',
              )}
            >
              <input
                ref={option === 'free' ? freeRef : undefined}
                type="radio"
                name="account"
                value={option}
                checked={value === option}
                onChange={() => onChange(option)}
                // Stops the browser from restoring a choice that React state does not have.
                autoComplete="off"
                className="sr-only"
              />
              {option === 'none' ? t('accountNone') : t('accountFree')}
            </label>
          ))}
        </div>
      </fieldset>

      {value === 'free' && (
        <div className="border-2 border-[var(--border)] bg-[var(--card)] p-4 shadow-[6px_6px_0_var(--border)] sm:p-8">
          <p className="max-w-xl">{t('accountFreeBenefit')}</p>
          <p className="mb-6 mt-3 max-w-xl text-balance text-sm text-[var(--muted-foreground)]">{t('accountFreeReady')}</p>
          <a href={SIGN_UP_URL} className={buttonVariants()}>
            {t('accountFreeCta')}
          </a>
        </div>
      )}
    </>
  );
}
