// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { renderTabBar, type TabName } from '../components/tab-bar.js';

describe('renderTabBar', () => {
  let container: HTMLElement;
  let onTabChange: Mock<(tab: TabName) => void>;

  beforeEach(() => {
    container = document.createElement('div');
    onTabChange = vi.fn<(tab: TabName) => void>();
    (globalThis as any).chrome = {
      runtime: { getURL: vi.fn((p: string) => `chrome-extension://test/${p}`), id: 'test-id' },
      tabs: { create: vi.fn() },
      storage: { local: { get: vi.fn(), set: vi.fn() }, session: { get: vi.fn(), set: vi.fn() } },
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    };
  });

  it('renders 5 tab buttons', () => {
    renderTabBar(container, 'dashboard', onTabChange);
    const buttons = container.querySelectorAll('button[data-tab]');
    expect(buttons).toHaveLength(5);
  });

  it('marks the active tab with active class', () => {
    renderTabBar(container, 'history', onTabChange);
    const activeBtn = container.querySelector('button[data-tab="history"]');
    expect(activeBtn?.className).toContain('tab-button--active');
  });

  it('clicking a tab calls onTabChange with correct tab name', () => {
    renderTabBar(container, 'dashboard', onTabChange);
    const statsBtn = container.querySelector('button[data-tab="stats"]') as HTMLButtonElement;
    statsBtn.click();
    expect(onTabChange).toHaveBeenCalledWith('stats');
  });

  it('keeps keyboard focus on the active tab when the bar is rebuilt', () => {
    document.body.appendChild(container);
    renderTabBar(container, 'dashboard', onTabChange);
    container.querySelector<HTMLElement>('[data-tab="stats"]')?.focus();

    renderTabBar(container, 'stats', onTabChange);

    expect(document.activeElement).toBe(container.querySelector('[data-tab="stats"]'));
    container.remove();
  });

  it('renders open-in-tab button', () => {
    renderTabBar(container, 'dashboard', onTabChange);
    expect(container.querySelector('.open-in-tab-btn')).not.toBeNull();
  });

  it('non-active tabs do not have active class', () => {
    renderTabBar(container, 'dashboard', onTabChange);
    const historyBtn = container.querySelector('button[data-tab="history"]');
    expect(historyBtn?.className).not.toContain('tab-button--active');
  });
});
