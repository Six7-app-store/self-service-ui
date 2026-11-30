// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import '/test/jsdom-stubs.js';
import { renderView } from '/test/render-harness.jsx';
import { Catalog } from './catalog.jsx';
import { AppDetail } from './app-detail.jsx';
import { Deployments } from './deployments.jsx';
import { MyAccess } from './my-access.jsx';
import { DeploymentDetail } from './deployment-detail.jsx';
import { OpenStackAccess } from './credentials.jsx';

// Render smoke tests for the App Store views, against a fetch that
// answers like the backend. They check that each view renders and that the
// role decides what it offers — not what it looks like.

const APPS = [
    { appId: 'ubuntu', name: 'Ubuntu Desktop', description: 'Linux for courses', releaseTag: 'v1.0', is_private: false, created_at: '2026-09-01' },
    { appId: 'lab', name: 'Programming lab', description: '', releaseTag: 'v2.1', is_private: true, created_at: '2026-09-02' },
];
const APP = { ...APPS[0], git_link: 'https://github.com/example/ubuntu', approvedVersions: ['v1.0'], versions: [{ version: 'v1.0', name: 'v1.0', prerelease: 'False' }] };
const DEPLOYMENTS = [{ deploymentId: 'd1', appId: 'ubuntu', name: 'Linux course', status: 'success', created_at: '2026-09-29' }];
const ACCESS = { user_accounts: { 'Team-1-anna': { username: 'anna', ip: '10.0.0.5', port: 22, auth: 's3cret', type: 'password', protocol: 'ssh' } }, team_vms: {} };

function backend(role, overrides = {}) {
    const routes = {
        '/api/app-store/users/me': { role },
        '/api/app-store/apps/': APPS,
        '/api/app-store/apps/ubuntu': APP,
        '/api/app-store/apps/ubuntu/variables': [],
        '/api/app-store/deployments/': DEPLOYMENTS,
        '/api/app-store/deployments/d1/my-access': ACCESS,
        ...overrides,
    };
    return vi.fn(async url => {
        const path = new URL(url, 'http://localhost').pathname;
        if (!(path in routes)) return new Response('', { status: 404 });
        return new Response(JSON.stringify(routes[path]), { headers: { 'content-type': 'application/json' } });
    });
}

describe('App Store views', () => {
    beforeEach(() => {
        window.appconfig = { appStoreBaseUrl: '/api/app-store', appStoreFrontendUrl: 'http://store.example' };
    });
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
    });

    it('lists the catalog and filters it', async () => {
        vi.stubGlobal('fetch', backend('teacher'));
        renderView(<Catalog />);
        expect(await screen.findByText('Ubuntu Desktop')).toBeTruthy();
        fireEvent.change(screen.getByLabelText('Search apps'), { target: { value: 'nothing like it' } });
        expect(screen.getByText('No matching apps')).toBeTruthy();
    });

    it('offers a teacher one-click deployment of an app without inputs', async () => {
        vi.stubGlobal('fetch', backend('teacher'));
        renderView(<AppDetail params={{ id: 'ubuntu' }} />);
        const button = await screen.findByRole('button', { name: /Deploy now/ });
        await vi.waitFor(() => expect(button.disabled).toBe(false));
    });

    it('asks for the inputs a version needs right here, without handing over', async () => {
        vi.stubGlobal('fetch', backend('teacher', {
            '/api/app-store/apps/ubuntu/variables': [{ name: 'admin_password', type: 'string', required: true }],
        }));
        renderView(<AppDetail params={{ id: 'ubuntu' }} />);
        const input = await screen.findByRole('textbox', { name: /admin_password/ });
        const button = screen.getByRole('button', { name: /Deploy now/ });
        expect(button.disabled).toBe(true);
        expect(screen.getByText(/Still to fill in: admin_password/)).toBeTruthy();
        fireEvent.change(input, { target: { value: 'geheim' } });
        await vi.waitFor(() => expect(button.disabled).toBe(false));
        expect(screen.queryByRole('link', { name: /Configure in App Store/ })).toBeNull();
    });

    it('offers the images of the own project as radio buttons', async () => {
        vi.stubGlobal('fetch', backend('teacher', {
            '/api/app-store/apps/ubuntu/variables': [{ name: 'image_name', type: 'string', osType: 'image', osMode: 'name', required: true }],
            '/api/app-store/openstack-resources/images': [{ id: 'i1', name: 'Ubuntu 24.04' }, { id: 'i2', name: 'Debian 12' }],
        }));
        renderView(<AppDetail params={{ id: 'ubuntu' }} />);
        const ubuntu = await screen.findByRole('radio', { name: 'Ubuntu 24.04' });
        expect(screen.getByRole('radio', { name: 'Debian 12' })).toBeTruthy();
        fireEvent.click(ubuntu);
        await vi.waitFor(() => expect(screen.getByRole('button', { name: /Deploy now/ }).disabled).toBe(false));
    });

    it('lets a teacher give a course access, one environment per student', async () => {
        vi.stubGlobal('fetch', backend('teacher', {
            '/api/app-store/courses/': [{ courseId: 'c1', name: 'WWI 24A' }],
            '/api/app-store/courses/c1/users': [
                { userId: 's1', username: 'anna', email: 'anna@dhbw.de', role: 'student' },
                { userId: 't1', username: 'prof', email: 'prof@dhbw.de', role: 'teacher' },
            ],
        }));
        renderView(<AppDetail params={{ id: 'ubuntu' }} />);
        fireEvent.click(await screen.findByRole('radio', { name: /One environment per person/ }));
        expect((await screen.findAllByLabelText('Course')).length).toBeGreaterThan(0);
    });

    it('shows the changelog of the deployable versions', async () => {
        vi.stubGlobal('fetch', backend('student', {
            '/api/app-store/apps/ubuntu': { ...APP, versions: [{ version: 'v1.0', name: 'Erste Version', description: 'Python 3.12 vorinstalliert', prerelease: 'False' }] },
        }));
        renderView(<AppDetail params={{ id: 'ubuntu' }} />);
        expect(await screen.findByRole('heading', { name: 'Changelog' })).toBeTruthy();
        expect(await screen.findByText('Python 3.12 vorinstalliert')).toBeTruthy();
    });

    it('asks before deleting an environment and highlights Cancel', async () => {
        const fetch = backend('teacher', {
            '/api/app-store/users/me': { role: 'teacher', userId: 't1' },
            '/api/app-store/deployments/d1': { ...DEPLOYMENTS[0], userId: 't1', app: { name: 'Ubuntu Desktop' }, user: { username: 'prof' }, teams: [] },
        });
        vi.stubGlobal('fetch', fetch);
        renderView(<DeploymentDetail params={{ id: 'd1' }} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
        const cancel = await screen.findByRole('button', { name: 'Cancel' });
        const confirm = screen.getByRole('button', { name: 'Delete for good' });
        expect(cancel.getAttribute('data-variant') ?? 'filled').toBe('filled');
        expect(cancel.hasAttribute('data-autofocus')).toBe(true);
        expect(confirm.getAttribute('data-variant')).toBe('default');
        fireEvent.click(cancel);
        expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    });

    it('lets a teacher store the OpenStack access in the portal', async () => {
        vi.stubGlobal('fetch', backend('teacher', {
            '/api/app-store/me/openstack-credentials': { has_credential: false, is_locked: false, active_deployments: 0 },
        }));
        renderView(<OpenStackAccess />);
        expect(await screen.findByRole('heading', { name: 'Store access' })).toBeTruthy();
        expect(screen.getByRole('button', { name: /Save and check/ }).disabled).toBe(true);
    });

    it('never offers a student the deploy form', async () => {
        vi.stubGlobal('fetch', backend('student'));
        renderView(<AppDetail params={{ id: 'ubuntu' }} />);
        expect(await screen.findByText(/Your lecturers set environments up/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Deploy now/ })).toBeNull();
    });

    it('points a student from their environments to My Access', async () => {
        vi.stubGlobal('fetch', backend('student'));
        renderView(<Deployments />);
        expect(await screen.findByRole('heading', { name: 'My environments' })).toBeTruthy();
        expect((await screen.findByRole('link', { name: /Credentials/ })).getAttribute('href')).toBe('/my-access');
    });

    it('shows the own credentials under My Access', async () => {
        vi.stubGlobal('fetch', backend('student'));
        renderView(<MyAccess />);
        expect(await screen.findByRole('heading', { name: 'My Access' })).toBeTruthy();
        expect(await screen.findByRole('heading', { name: 'Linux course' })).toBeTruthy();
        expect(await screen.findByText('anna')).toBeTruthy();
        expect(screen.getByText('10.0.0.5:22')).toBeTruthy();
    });

    it('leaves out deployments that are not the user\'s or not deployed yet', async () => {
        const fetch = backend('teacher', {
            '/api/app-store/deployments/': [
                ...DEPLOYMENTS,
                { deploymentId: 'd2', appId: 'lab', name: 'Someone else\'s lab', status: 'success' },
                { deploymentId: 'd3', appId: 'ubuntu', name: 'Still deploying', status: 'running' },
            ],
        });
        vi.stubGlobal('fetch', fetch);
        renderView(<MyAccess />);
        expect(await screen.findByText('anna')).toBeTruthy();
        // d2 answers 404 (not in the routes): not the user's, so not shown.
        await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/d2/my-access'))).toBe(true));
        expect(screen.queryByText('Someone else\'s lab')).toBeNull();
        // d3 has no machines yet: not even asked.
        expect(fetch.mock.calls.some(([url]) => url.includes('/d3/my-access'))).toBe(false);
        expect(screen.queryByText('Still deploying')).toBeNull();
    });

    it('says so when there are no credentials yet', async () => {
        vi.stubGlobal('fetch', backend('student', { '/api/app-store/deployments/': [] }));
        renderView(<MyAccess />);
        expect(await screen.findByText('No credentials yet')).toBeTruthy();
    });

    it('explains a refused dev login instead of reporting an expired session', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
        renderView(<Catalog />, { auth: { useDummyAuth: true } });
        expect(await screen.findByText(/development login cannot load App Store data/)).toBeTruthy();
    });
});
