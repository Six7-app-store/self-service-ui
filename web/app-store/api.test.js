import { describe, it, expect, vi } from 'vitest';
import {
    accessDenied, accessEntries, cleanDescription, createAppStoreApi, deploymentActions, deploymentPayload, fieldKind,
    filterApps, frontendLink, initialValues, isStaff, missingInputs, plainSummary, isDeployed, releaseNotes,
    resourceOptions, statusColor, teamsFor, versionOptions,
} from './api.js';

const json = (data, init = {}) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' }, ...init });

describe('App Store client', () => {
    it('loads every page and uses only the BFF cookie, never a token', async () => {
        const fetchImpl = vi.fn()
            .mockResolvedValueOnce(json(Array.from({ length: 100 }, (_, appId) => ({ appId }))))
            .mockResolvedValueOnce(json([{ appId: 100 }]));
        const api = createAppStoreApi({ baseUrl: '/api/app-store/', fetchImpl });
        expect(await api.apps()).toHaveLength(101);
        expect(fetchImpl.mock.calls[1][0]).toBe('/api/app-store/apps/?skip=100&limit=100');
        expect(fetchImpl.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin', redirect: 'error', headers: { Accept: 'application/json' } });
    });

    it('reports a 401 and keeps the status for the view', async () => {
        const onUnauthorized = vi.fn();
        const api = createAppStoreApi({ baseUrl: '/api/app-store', onUnauthorized, fetchImpl: vi.fn().mockResolvedValue(new Response('', { status: 401 })) });
        await expect(api.apps()).rejects.toMatchObject({ status: 401 });
        expect(onUnauthorized).toHaveBeenCalledOnce();
    });

    it('does not mistake a 403 for an expired session', async () => {
        const onUnauthorized = vi.fn();
        const api = createAppStoreApi({ baseUrl: '/api/app-store', onUnauthorized, fetchImpl: vi.fn().mockResolvedValue(new Response('', { status: 403 })) });
        await expect(api.deployments()).rejects.toMatchObject({ status: 403 });
        expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it('rejects a login page returned with HTTP 200', async () => {
        const api = createAppStoreApi({ baseUrl: '/api/app-store', fetchImpl: vi.fn().mockResolvedValue(new Response('<html>Login</html>', { headers: { 'content-type': 'text/html' } })) });
        await expect(api.apps()).rejects.toThrow('not JSON');
    });

    it('carries the structured reason of a refused create', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(json({ detail: { reason: 'openstack_credentials_missing' } }, { status: 412 }));
        const api = createAppStoreApi({ baseUrl: '/api/app-store', fetchImpl });
        await expect(api.createDeployment({ name: 'x' })).rejects.toMatchObject({ status: 412, reason: 'openstack_credentials_missing' });
        expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"x"}' });
    });

    it('encodes IDs and forwards cancellation', async () => {
        const fetchImpl = vi.fn(async () => json({}));
        const signal = new AbortController().signal;
        const api = createAppStoreApi({ baseUrl: '/api/app-store', fetchImpl });
        await api.app('a/b', signal);
        expect(fetchImpl).toHaveBeenCalledWith('/api/app-store/apps/a%2Fb', expect.objectContaining({ signal }));
        await api.appVariables('a', 'v1.0 beta');
        expect(fetchImpl.mock.calls[1][0]).toBe('/api/app-store/apps/a/variables?version=v1.0%20beta');
    });

    it('refuses unsafe or absent handoff URLs', () => {
        vi.stubGlobal('window', { location: { origin: 'https://portal.example' } });
        expect(frontendLink('javascript:alert(1)', '/apps')).toBeNull();
        expect(frontendLink('', '/apps')).toBeNull();
        expect(frontendLink('https://store.example/', '/apps/123')).toBe('https://store.example/apps/123');
        vi.unstubAllGlobals();
    });
});

describe('roles and status', () => {
    it('counts teachers and admins as staff, nobody else', () => {
        expect(isStaff({ role: 'teacher' })).toBe(true);
        expect(isStaff({ role: 'admin' })).toBe(true);
        expect(isStaff({ role: 'student' })).toBe(false);
        expect(isStaff(undefined)).toBe(false);
    });

    // A deployment without any task has status null; that used to throw.
    it('colours every status, including none', () => {
        expect(statusColor(null)).toBe('gray');
        expect(statusColor('success')).toBe('green');
        expect(statusColor('pause_failed')).toBe('red');
        expect(statusColor('running')).toBe('blue');
        expect(statusColor('paused')).toBe('gray');
    });
});

describe('one-click deployment', () => {
    it('lists stable versions before prereleases', () => {
        const options = versionOptions([
            { version: 'v2.0-rc1', name: 'v2.0-rc1', prerelease: 'True' },
            { version: 'v1.0', name: 'First', prerelease: 'False' },
            { name: 'no tag' },
        ], ['v1.0', 'v2.0-rc1']);
        expect(options.map(o => o.value)).toEqual(['v1.0', 'v2.0-rc1']);
        expect(options[0].label).toBe('v1.0 – First');
    });

    it('does not offer tags without approval', () => {
        expect(versionOptions([{ version: 'v1' }, { version: 'unreviewed' }], ['v1']).map(v => v.value)).toEqual(['v1']);
        expect(versionOptions([{ version: 'unreviewed' }])).toEqual([]);
        expect(versionOptions([], ['v1']).map(v => v.value)).toEqual(['v1']);
    });

    it('sends what the existing wizard sends without teams and inputs', () => {
        expect(deploymentPayload({ name: '  Linux ', appId: 'a', releaseTag: 'v1.0' }))
            .toEqual({ name: 'Linux', appId: 'a', releaseTag: 'v1.0', userInputVar: { tofu: {} }, teams: [] });
    });

    it('reads the changelog entry of a version from its release', () => {
        const versions = [{ version: 'v2', name: 'Python 3.12', description: ' - neu \n', published_at: '2026-10-01' }, { version: 'v1', name: 'v1' }];
        expect(releaseNotes(versions, 'v2')).toEqual({ notes: '- neu', title: 'Python 3.12', date: '2026-10-01' });
        expect(releaseNotes(versions, 'v1')).toEqual({ notes: '', title: null, date: null });
        expect(releaseNotes(versions, 'gone').notes).toBe('');
    });
});

describe('deploying in the portal', () => {
    const members = [
        { userId: 'u1', username: 'anna' },
        { userId: 'u2', username: 'ben' },
    ];

    it('picks a control for every kind of variable', () => {
        expect(fieldKind({ type: 'string', osType: 'file' })).toBe('file');
        expect(fieldKind({ type: 'string', osType: 'image' })).toBe('resource');
        expect(fieldKind({ type: 'string', osType: 'image', markerError: { message: 'x' } })).toBe('text');
        expect(fieldKind({ type: 'string', allowedValues: ['a', 'b'] })).toBe('select');
        expect(fieldKind({ type: 'bool' })).toBe('bool');
        expect(fieldKind({ type: 'number' })).toBe('number');
        expect(fieldKind({ type: 'list(string)' })).toBe('list');
        expect(fieldKind({ type: 'string' })).toBe('text');
    });

    it('starts every field at its default', () => {
        expect(initialValues([
            { name: 'size', type: 'number', default: 2 },
            { name: 'debug', type: 'bool', default: false },
            { name: 'tags', type: 'list(string)', default: ['a', 'b'] },
            { name: 'nets', type: 'list(string)', osType: 'network', osMulti: true, default: null },
            { name: 'pw', type: 'string', required: true },
        ])).toEqual({ size: '2', debug: false, tags: 'a, b', nets: [], pw: '' });
    });

    it('builds teams like the existing wizard', () => {
        expect(teamsFor('none', members)).toEqual([]);
        expect(teamsFor('one', members).map(t => [t.name, t.userIds])).toEqual([['Team-1', ['u1', 'u2']]]);
        expect(teamsFor('each', members).map(t => [t.name, t.userIds])).toEqual([['Team-1', ['u1']], ['Team-2', ['u2']]]);
        expect(teamsFor('each', [])).toEqual([]);
    });

    it('says what is still missing', () => {
        const variables = [
            { name: 'pw', type: 'string', required: true },
            { name: 'cfg', type: 'string', osType: 'file', required: true },
            { name: 'login', type: 'string', varScope: 'user', required: true },
            { name: 'opt', type: 'string', required: false },
        ];
        expect(missingInputs(variables, { pw: ' ' }, {}, []).map(m => [m.name, m.reason]))
            .toEqual([['pw', 'required'], ['cfg', 'required'], ['login', 'needsTeams']]);
        expect(missingInputs(variables, { pw: 'x', login: 'y' }, { cfg: { name: 'a' } }, teamsFor('one', members))).toEqual([]);
    });

    it('sends values, scoped values per slot and files', () => {
        const teams = teamsFor('each', members);
        const file = { name: 'a.txt', content_b64: 'YQ==', size: 1, content_type: 'text/plain' };
        const payload = deploymentPayload({
            name: 'Kurs', appId: 'a', releaseTag: 'v1', teams,
            variables: [
                { name: 'count', type: 'number' },
                { name: 'debug', type: 'bool' },
                { name: 'empty', type: 'string' },
                { name: 'tags', type: 'list(string)' },
                { name: 'team_pw', type: 'string', varScope: 'team' },
                { name: 'user_pw', type: 'string', varScope: 'user' },
                { name: 'cfg', type: 'string', osType: 'file', osScope: 'all' },
            ],
            values: { count: '3', debug: false, empty: '', tags: 'a, b,', team_pw: 's', user_pw: 'u' },
            files: { cfg: file },
        });
        expect(payload.userInputVar.tofu).toEqual({
            count: 3,
            debug: false,
            tags: ['a', 'b'],
            team_pw: { 'Team-1': 's', 'Team-2': 's' },
            user_pw: { 'Team-1-anna': 'u', 'Team-2-ben': 'u' },
        });
        expect(payload.files).toEqual({ cfg: { all: file } });
        expect(payload.teams).toEqual([{ name: 'Team-1', userIds: ['u1'] }, { name: 'Team-2', userIds: ['u2'] }]);
    });

    it('leaves scoped values out while there are no teams', () => {
        const payload = deploymentPayload({
            name: 'x', appId: 'a', releaseTag: 'v1',
            variables: [{ name: 'team_pw', type: 'string', varScope: 'team' }], values: { team_pw: 's' },
        });
        expect(payload.userInputVar.tofu).toEqual({});
    });

    it('offers OpenStack resources by name or ID, narrowed to the allowed ones', () => {
        const items = [{ id: 'id-1111-aaaa', name: 'Ubuntu 24.04' }, { id: 'id-2222', name: 'Debian' }, { id: 'id-3', name: 'Ubuntu 24.04' }];
        expect(resourceOptions({ osMode: 'name' }, items).map(o => o.value)).toEqual(['Ubuntu 24.04', 'Debian']);
        expect(resourceOptions({ osMode: 'id' }, items)[0]).toEqual({ value: 'id-1111-aaaa', label: 'Ubuntu 24.04 (id-1111-)' });
        expect(resourceOptions({ allowedValues: ['Debian'] }, items).map(o => o.value)).toEqual(['Debian']);
    });

    it('drops the @openstack markers from descriptions', () => {
        expect(cleanDescription('Basis-Image @openstack:image:name für die VM')).toBe('Basis-Image für die VM');
        expect(cleanDescription(undefined)).toBe('');
    });

    it('offers only the actions a state allows', () => {
        expect(deploymentActions('success')).toEqual({ pause: true, resume: false, remove: true });
        expect(deploymentActions('paused')).toEqual({ pause: false, resume: true, remove: true });
        expect(deploymentActions('running')).toEqual({ pause: false, resume: false, remove: false });
        expect(deploymentActions('failed').remove).toBe(true);
    });
});

describe('access credentials', () => {
    it('builds one entry per account with an address', () => {
        const entries = accessEntries({
            user_accounts: {
                a: { username: 'anna', ip: '10.0.0.5', port: 22, auth: 'pw', type: 'password', protocol: 'ssh' },
                b: { username: 'ben', auth: 'KEY', type: 'ssh_key' },
            },
            team_vms: { 'Team-1': { floating_ip: '192.0.2.7' } },
        });
        expect(entries[0]).toMatchObject({ username: 'anna', address: '10.0.0.5:22', protocol: 'ssh', secret: 'pw', secretIsKey: false });
        expect(entries[1]).toMatchObject({ username: 'ben', address: '192.0.2.7', secretIsKey: true });
    });

    it('treats an empty answer as no credentials, not an error', () => {
        expect(accessEntries({ user_accounts: {}, team_vms: {} })).toEqual([]);
        expect(accessEntries(undefined)).toEqual([]);
    });

    it('asks for credentials only once a deployment has finished', () => {
        expect(isDeployed('success')).toBe(true);
        expect(isDeployed('paused')).toBe(true);
        for (const status of ['pending', 'running', 'failed', 'destroyed', null]) expect(isDeployed(status)).toBe(false);
    });

    it('reads 403 and 404 as "not yours", anything else as a failure', () => {
        expect(accessDenied({ status: 403 })).toBe(true);
        expect(accessDenied({ status: 404 })).toBe(true);
        expect(accessDenied({ status: 500 })).toBe(false);
        expect(accessDenied(new Error('network'))).toBe(false);
    });
});

describe('catalog filter', () => {
    const apps = [
        { name: 'Zeta', description: 'Linux', is_private: false, created_at: '2026-01-01' },
        { name: 'Alpha', description: 'Windows', is_private: true, created_at: '2026-02-01' },
    ];
    it('searches name and description, filters visibility, sorts', () => {
        expect(filterApps(apps, { search: 'linux', visibility: 'all', sort: 'name' }, 'de').map(a => a.name)).toEqual(['Zeta']);
        expect(filterApps(apps, { search: '', visibility: 'private', sort: 'name' }, 'de').map(a => a.name)).toEqual(['Alpha']);
        expect(filterApps(apps, { search: '', visibility: 'all', sort: 'name' }, 'de').map(a => a.name)).toEqual(['Alpha', 'Zeta']);
        expect(filterApps(apps, { search: '', visibility: 'all', sort: 'newest' }, 'de').map(a => a.name)).toEqual(['Alpha', 'Zeta']);
    });
});

describe('catalog card summary', () => {
    it('reduces Markdown to its words', () => {
        const md = '# GitLab CE – Git pro Student\n\nDeploy für **jedes** Team.\n\n| Phase | Dauer |\n|---|---|\n| Start | 2 Min |\n\n- [Docs](https://x.example) mit `code`';
        expect(plainSummary(md)).toBe('GitLab CE – Git pro Student Deploy für jedes Team. Phase Dauer Start 2 Min Docs mit code');
        expect(plainSummary('')).toBe('');
        expect(plainSummary(null)).toBe('');
    });
});
