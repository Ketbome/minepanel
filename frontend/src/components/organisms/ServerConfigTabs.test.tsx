import { Suspense } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/lib/hooks/useLanguage';
import { useServerNavStore } from '@/lib/store/server-nav-store';
import type { ServerConfig } from '@/lib/types/types';
import { getCurrentUser } from '@/services/users/users.service';
import { ServerConfigTabs } from './ServerConfigTabs';

vi.mock('next/dynamic', async () => {
  const React = await import('react');
  return {
    // Next's `dynamic` loader already resolves to the component itself.
    default: (loader: () => Promise<React.ComponentType>) =>
      React.lazy(async () => ({ default: await loader() })),
  };
});

vi.mock('@/services/users/users.service', () => ({ getCurrentUser: vi.fn() }));

// Tab bodies are lazy chunks with their own data hooks; this test is about which
// tabs exist and can be selected, so the default and Integrations bodies collapse
// to markers that are easy to find (or prove absent) in the DOM.
vi.mock('@/components/molecules/Tabs/ServerTypeTab', () => ({ ServerTypeTab: () => <div data-testid="server-type-tab" /> }));
vi.mock('@/components/molecules/Tabs/IntegrationsTab', () => ({ IntegrationsTab: () => <div data-testid="integrations-tab" /> }));

const config = { id: 'srv', serverName: 'Survival', edition: 'JAVA', serverType: 'PAPER', minecraftVersion: '1.21' } as unknown as ServerConfig;

const tabValues = () => useServerNavStore.getState().items.map((item) => item.value);
const paletteValues = () => useServerNavStore.getState().paletteItems.map((item) => item.value);

const renderTabs = (role: 'ADMIN' | 'USER') => {
  vi.mocked(getCurrentUser).mockResolvedValue({ role } as never);
  return render(
    <Suspense fallback={null}>
      <LanguageProvider>
        <ServerConfigTabs serverId="srv" config={config} updateConfig={vi.fn()} saveConfig={async () => true} serverStatus="stopped" isSaving={false} />
      </LanguageProvider>
    </Suspense>,
  );
};

describe('ServerConfigTabs admin-only Integrations tab', () => {
  beforeEach(() => {
    window.location.hash = '';
    localStorage.clear();
    useServerNavStore.getState().clear();
  });

  afterEach(() => {
    cleanup();
    useServerNavStore.getState().clear();
  });

  it('does not offer the Integrations tab to a non-admin', async () => {
    renderTabs('USER');
    // The role resolves after the first render; the hash rewrite only happens once
    // it has, so this waits for the guard to be in effect rather than just mounted.
    await waitFor(() => expect(window.location.hash).toBe('#type'));

    expect(tabValues()).not.toContain('integrations');
    expect(paletteValues()).not.toContain('integrations');
    expect(screen.queryByTestId('server-type-tab')).not.toBeNull();
    expect(screen.queryByTestId('integrations-tab')).toBeNull();
  });

  it('cannot reach Integrations from the URL hash as a non-admin', async () => {
    window.location.hash = 'integrations';
    renderTabs('USER');
    await waitFor(() => expect(window.location.hash).toBe('#type'));

    expect(useServerNavStore.getState().active).toBe('type');
    expect(screen.queryByTestId('integrations-tab')).toBeNull();

    // A later hash change must not select it either.
    window.location.hash = 'integrations';
    window.dispatchEvent(new HashChangeEvent('hashchange'));

    await waitFor(() => expect(useServerNavStore.getState().active).toBe('type'));
    expect(screen.queryByTestId('integrations-tab')).toBeNull();
  });

  it('offers the Integrations tab to an admin', async () => {
    renderTabs('ADMIN');
    await waitFor(() => expect(tabValues()).toContain('integrations'));

    expect(paletteValues()).toContain('integrations');
  });

  it('opens a deep link to Integrations for an admin', async () => {
    window.location.hash = 'integrations';
    renderTabs('ADMIN');

    expect(await screen.findByTestId('integrations-tab')).not.toBeNull();
    await waitFor(() => expect(useServerNavStore.getState().active).toBe('integrations'));
  });
});
