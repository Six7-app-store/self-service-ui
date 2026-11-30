// Client and pure rules for the DHBW App Store backend (FastAPI).
//
// Requests are same-origin and carry no token: in a deployment the oauth2-proxy
// in front injects the Keycloak bearer (see APP-STORE.md). The dev login's
// dummy identity is NOT an App Store login — the backend only accepts a real
// access token, so in that mode every call answers 401.

// HTTP statuses the views tell apart.
export const UNAUTHORIZED = 401;
export const FORBIDDEN = 403;
export const NOT_FOUND = 404;
export const PRECONDITION_FAILED = 412;
const NO_CONTENT = 204;

// The backend's page size limit; `list` walks pages of this size.
const PAGE_SIZE = 100;

// The list endpoint of each `@openstack:<type>` marker.
export const OS_RESOURCE_PATHS = {
    network: 'networks',
    subnet: 'subnets',
    flavor: 'flavors',
    image: 'images?status=active',
    keypair: 'keypairs',
    security_group: 'security-groups',
    floating_ip_pool: 'floating-ip-pools',
    volume: 'volumes',
    router: 'routers',
    availability_zone: 'availability-zones',
};

/**
 * createAppStoreApi returns the backend calls this UI makes.
 *
 * `onUnauthorized` runs on every 401 — the caller decides whether that means
 * "session expired" (behind the proxy) or "not possible here" (dev login).
 * Errors carry `status` and, where the backend sends one, the structured
 * `reason` (e.g. `role_required`, `openstack_credentials_missing`).
 */
export function createAppStoreApi({ baseUrl, onUnauthorized = () => {}, fetchImpl = fetch }) {
    const root = baseUrl.replace(/\/$/, '');

    async function request(path, { method = 'GET', body, signal } = {}) {
        const headers = { Accept: 'application/json' };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        // redirect: 'error' — a proxy answering an expired session with a
        // redirect to the login page must fail here, not hand that HTML page
        // to the JSON parser as if it were data.
        const response = await fetchImpl(`${root}${path}`, {
            method,
            credentials: 'same-origin',
            redirect: 'error',
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
        });
        if (response.status === UNAUTHORIZED) onUnauthorized();
        if (!response.ok) throw await httpError(response);
        // A delete answers 204 without a body: nothing to parse, and no error.
        if (response.status === NO_CONTENT) return null;
        if (!response.headers.get('content-type')?.includes('application/json')) {
            throw new Error('App Store response is not JSON');
        }
        return response.json();
    }

    async function list(path, signal) {
        const result = [];
        for (let skip = 0; ; skip += PAGE_SIZE) {
            const page = await request(`${path}?skip=${skip}&limit=${PAGE_SIZE}`, { signal });
            if (!Array.isArray(page)) throw new Error('App Store response is not a list');
            result.push(...page);
            if (page.length < PAGE_SIZE) return result;
        }
    }

    const id = value => encodeURIComponent(value);

    return {
        me: signal => request('/users/me', { signal }),
        apps: signal => list('/apps/', signal),
        app: (appId, signal) => request(`/apps/${id(appId)}`, { signal }),
        appVariables: (appId, version, signal) =>
            request(`/apps/${id(appId)}/variables?version=${id(version)}`, { signal }),
        deployments: signal => list('/deployments/', signal),
        deployment: (deploymentId, signal) => request(`/deployments/${id(deploymentId)}`, { signal }),
        myAccess: (deploymentId, signal) => request(`/deployments/${id(deploymentId)}/my-access`, { signal }),
        createDeployment: body => request('/deployments/', { method: 'POST', body }),
        deleteDeployment: deploymentId => request(`/deployments/${id(deploymentId)}`, { method: 'DELETE' }),
        pauseDeployment: deploymentId => request(`/deployments/${id(deploymentId)}/pause`, { method: 'POST' }),
        resumeDeployment: deploymentId => request(`/deployments/${id(deploymentId)}/resume`, { method: 'POST' }),
        courses: signal => list('/courses/', signal),
        courseMembers: (courseId, signal) => request(`/courses/${id(courseId)}/users`, { signal }),
        osResources: (osType, signal) => request(`/openstack-resources/${OS_RESOURCE_PATHS[osType]}`, { signal }),
        credentials: signal => request('/me/openstack-credentials', { signal }),
        saveCredentialsYaml: ({ cloudsYaml, cloudName }) => request('/me/openstack-credentials/from-yaml', {
            method: 'PUT', body: { clouds_yaml: cloudsYaml, cloud_name: cloudName?.trim() || null },
        }),
        testCredentials: () => request('/me/openstack-credentials/test', { method: 'POST' }),
        deleteCredentials: () => request('/me/openstack-credentials', { method: 'DELETE' }),
    };
}

// httpError turns a failed response into an Error with `status` and `reason`.
// FastAPI sends `{"detail": "..."}` or `{"detail": {"reason": "..."}}`; a body
// that is not JSON (a proxy's error page) leaves both message parts generic.
async function httpError(response) {
    let detail;
    try {
        detail = (await response.json())?.detail;
    } catch {
        detail = undefined;
    }
    const reason = typeof detail === 'object' && detail !== null ? detail.reason : undefined;
    const message = typeof detail === 'string' ? detail : (detail?.message || reason);
    const error = new Error(message ? `App Store HTTP ${response.status}: ${message}` : `App Store HTTP ${response.status}`);
    error.status = response.status;
    error.reason = reason;
    return error;
}

/**
 * frontendLink builds a link into the existing (Vue) App Store frontend, or
 * null when its address is missing or not http(s) — a configured
 * `javascript:` URL must never end up in an href.
 */
export function frontendLink(baseUrl, path) {
    if (!baseUrl) return null;
    try {
        const base = new URL(baseUrl, window.location.origin);
        if (!['http:', 'https:'].includes(base.protocol)) return null;
        return `${base.href.replace(/\/$/, '')}${path}`;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------
// Catalog

// filterApps applies the search box and the two selects. Search matches name
// and description, case-insensitively in the UI language.
export function filterApps(apps, { search, visibility, sort }, locale) {
    const needle = search.trim().toLocaleLowerCase(locale);
    return apps
        .filter(app => `${app.name} ${app.description || ''}`.toLocaleLowerCase(locale).includes(needle))
        .filter(app => visibility === 'all' || app.is_private === (visibility === 'private'))
        .sort((a, b) => sort === 'newest'
            ? Date.parse(b.created_at) - Date.parse(a.created_at)
            : a.name.localeCompare(b.name, locale));
}

/**
 * plainSummary turns a Markdown description into the plain text a catalog card
 * shows: headings, emphasis, code ticks, links and table rows reduced to
 * their words. Rendering the Markdown inside a three-line preview would show
 * a heading and nothing else; showing it raw showed `#` and `|---|`.
 */
export function plainSummary(markdown) {
    if (!markdown) return '';
    return markdown
        .split('\n')
        .filter(line => !/^\s*\|?\s*:?-{3,}/.test(line))      // table separator rows
        .map(line => line
            .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/, '')  // heading, quote, list markers
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')        // links and images → their text
            .replace(/[*_`~]+/g, '')                          // emphasis, code
            .replace(/\s*\|\s*/g, ' ')                        // table cells
            .trim())
        .filter(Boolean)
        .join(' ');
}

// ---------------------------------------------------------------------------
// Roles

// Staff set environments up; students get access to them. The backend enforces
// this (`role_required` on POST /deployments/), the UI only stops offering what
// would be refused.
export function isStaff(user) {
    return user?.role === 'teacher' || user?.role === 'admin';
}

// ---------------------------------------------------------------------------
// Deployment status

// States a deployment passes through on its own. While any deployment is in
// one of them the list polls; once all have settled it stops.
const TRANSITIONAL = new Set(['pending', 'running', 'destroying', 'pausing', 'resuming']);

export function isTransitional(status) {
    return TRANSITIONAL.has(status);
}

// States in which a deployment's machines exist, so my-access has something to
// return. Before (pending, running) or after (destroyed, failed) there is none.
const DEPLOYED = new Set(['success', 'pausing', 'paused', 'resuming', 'pause_failed', 'resume_failed']);

export function isDeployed(status) {
    return DEPLOYED.has(status);
}

// statusColor maps a status to a badge colour. `status` comes from the latest
// task and is null for a deployment that has none yet.
export function statusColor(status) {
    if (!status) return 'gray';
    if (status === 'success') return 'green';
    if (status.endsWith('failed')) return 'red';
    if (isTransitional(status)) return 'blue';
    return 'gray';
}

/**
 * deploymentActions says what the owner may do with a deployment in its
 * current state. Nothing while it is still changing on its own; the backend
 * refuses the rest anyway (409), this only keeps the buttons honest.
 */
export function deploymentActions(status) {
    return {
        pause: status === 'success' || status === 'resume_failed',
        resume: status === 'paused' || status === 'pause_failed',
        remove: !isTransitional(status) && status !== 'destroyed',
    };
}

// ---------------------------------------------------------------------------
// Versions

/**
 * versionOptions lists the tags a deployment can be created from, stable
 * releases first. Only tags listed in the backend's approval list are offered.
 */
export function versionOptions(versions, approvedVersions = []) {
    const available = new Map((versions ?? []).filter(v => v && typeof v.version === 'string').map(v => [v.version, v]));
    return [...new Set(approvedVersions ?? [])]
        .filter(tag => typeof tag === 'string' && tag)
        .map(tag => available.get(tag) ?? { version: tag })
        .map(v => ({ value: v.version, label: v.name && v.name !== v.version ? `${v.version} – ${v.name}` : v.version, prerelease: v.prerelease === 'True' }))
        .sort((a, b) => Number(a.prerelease) - Number(b.prerelease));
}

/**
 * releaseNotes is the changelog entry of one version: the release notes the
 * repository holds for that tag (GitHub/GitLab release), its title when it
 * says more than the tag, and when it was published.
 */
export function releaseNotes(versions, tag) {
    const entry = (versions ?? []).find(v => v && v.version === tag);
    const notes = typeof entry?.description === 'string' ? entry.description.trim() : '';
    const title = typeof entry?.name === 'string' && entry.name.trim() && entry.name !== tag ? entry.name.trim() : null;
    return { notes, title, date: entry?.published_at || null };
}

// ---------------------------------------------------------------------------
// Deploying from this UI

// A variable's scope: one value for everything, one per team, one per person.
export function variableScope(v) {
    return v.varScope || v.osScope || 'all';
}

const isList = type => /^(list|set|tuple)/.test(type || '');

/**
 * fieldKind decides which control a variable gets in the deploy form:
 * 'file', 'resource' (OpenStack list), 'select' (closed value set), 'bool',
 * 'number', 'list' (comma-separated) or 'text'. A variable whose marker is
 * broken falls back to text, as in the existing wizard.
 */
export function fieldKind(v) {
    if (v.osType === 'file') return 'file';
    if (v.osType && !v.markerError && OS_RESOURCE_PATHS[v.osType]) return 'resource';
    if (Array.isArray(v.allowedValues) && v.allowedValues.length > 0) return 'select';
    if (v.type === 'bool') return 'bool';
    if (v.type === 'number') return 'number';
    if (isList(v.type)) return 'list';
    return 'text';
}

// A description for people: without the `@openstack:…` markers.
export function cleanDescription(description) {
    return (description || '').replace(/@openstack:[\w:-]+/g, '').replace(/\s{2,}/g, ' ').trim();
}

// The value a field starts with: the HCL default, shown the way its control edits it.
function initialValue(v) {
    const kind = fieldKind(v);
    const d = v.default;
    if (kind === 'file') return null;
    if (kind === 'bool') return d === true || d === 'true';
    const multi = kind === 'resource' && v.osMulti;
    if (d === undefined || d === null) return multi ? [] : '';
    if (Array.isArray(d)) return multi ? d.map(String) : d.join(', ');
    if (typeof d === 'object') return JSON.stringify(d);
    return multi ? [String(d)] : String(d);
}

export function initialValues(variables) {
    return Object.fromEntries((variables ?? []).map(v => [v.name, initialValue(v)]));
}

const isEmpty = value => value === undefined || value === null
    || (typeof value === 'string' && value.trim() === '')
    || (Array.isArray(value) && value.length === 0);

// Required variables first, so the form opens on what has to be filled in;
// the rest have a default and sit under "advanced".
export function splitVariables(variables) {
    const required = [];
    const optional = [];
    for (const v of variables ?? []) (v.required ? required : optional).push(v);
    return { required, optional };
}

/**
 * teamsFor turns the chosen course members into the teams the backend takes:
 * 'none' — no teams, an environment for the deploying person only;
 * 'one' — everybody in one team; 'each' — a team per person. Team names
 * follow the existing wizard (`Team-1`, `Team-2` …), because scoped values
 * and the worker key by them.
 */
export function teamsFor(mode, members) {
    const people = (members ?? []).filter(m => m && m.userId);
    if (mode === 'none' || people.length === 0) return [];
    if (mode === 'one') return [{ name: 'Team-1', userIds: people.map(m => String(m.userId)), members: people }];
    return people.map((m, i) => ({ name: `Team-${i + 1}`, userIds: [String(m.userId)], members: [m] }));
}

// The slots of a variable: `all`, one per team, or `Team-username` per person.
export function slotKeys(v, teams) {
    const scope = variableScope(v);
    if (scope === 'team') return teams.map(t => t.name);
    if (scope === 'user') return teams.flatMap(t => t.members.map(m => `${t.name}-${m.username}`));
    return ['all'];
}

/**
 * missingInputs lists what keeps the form from being sent: required
 * variables without a value (or file), and required team or person values
 * while no students are chosen — there is nobody to give them to.
 */
export function missingInputs(variables, values, files, teams) {
    const missing = [];
    for (const v of variables ?? []) {
        if (!v.required) continue;
        if (variableScope(v) !== 'all' && teams.length === 0) {
            missing.push({ name: v.name, reason: 'needsTeams' });
        } else if (fieldKind(v) === 'file' ? !files?.[v.name] : isEmpty(values?.[v.name])) {
            missing.push({ name: v.name, reason: 'required' });
        }
    }
    return missing;
}

// One form value as OpenTofu takes it.
function storable(v, value) {
    const kind = fieldKind(v);
    if (kind === 'number') return Number(value);
    if (kind === 'bool') return Boolean(value);
    if (kind === 'list') return String(value).split(',').map(x => x.trim()).filter(Boolean);
    if (kind === 'resource' && v.osMulti && !Array.isArray(value)) return [value];
    return value;
}

/**
 * deploymentPayload is what POST /deployments/ receives — the same shape the
 * existing frontend's wizard sends. Empty values are left out so the HCL
 * default applies. A team or person variable gets the one value entered here
 * in every slot (every team, or every person); a file the same way.
 */
export function deploymentPayload({ name, appId, releaseTag, variables = [], values = {}, files = {}, teams = [] }) {
    const tofu = {};
    const fileMap = {};
    for (const v of variables) {
        const scoped = variableScope(v) !== 'all';
        if (scoped && teams.length === 0) continue;
        const slots = scoped ? slotKeys(v, teams) : null;
        if (fieldKind(v) === 'file') {
            const file = files[v.name];
            if (file) fileMap[v.name] = Object.fromEntries((slots ?? ['all']).map(slot => [slot, file]));
            continue;
        }
        const value = values[v.name];
        if (fieldKind(v) !== 'bool' && isEmpty(value)) continue;
        const stored = storable(v, value);
        tofu[v.name] = slots ? Object.fromEntries(slots.map(slot => [slot, stored])) : stored;
    }
    const payload = {
        name: name.trim(),
        appId,
        releaseTag,
        userInputVar: { tofu },
        teams: teams.map(({ name: teamName, userIds }) => ({ name: teamName, userIds })),
    };
    if (Object.keys(fileMap).length > 0) payload.files = fileMap;
    return payload;
}

// Upload limit per file, the same as the backend's.
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** readFileForUpload turns a browser File into the backend's upload shape. */
export async function readFileForUpload(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { name: file.name, content_b64: btoa(binary), size: file.size, content_type: file.type || null };
}

/**
 * resourceOptions turns an OpenStack list into select options. The stored
 * value is the name or the ID, as the variable's marker says (`osMode`); a
 * closed value set (`allowedValues`) narrows the list.
 */
export function resourceOptions(v, items) {
    const byId = v.osMode === 'id';
    const allowed = Array.isArray(v.allowedValues) && v.allowedValues.length ? new Set(v.allowedValues.map(String)) : null;
    const seen = new Set();
    const options = [];
    for (const item of items ?? []) {
        const value = String((byId ? item.id : item.name || item.id) ?? '');
        if (!value || seen.has(value) || (allowed && !allowed.has(value))) continue;
        seen.add(value);
        const label = item.name || item.id;
        options.push({ value, label: byId && label !== value ? `${label} (${value.slice(0, 8)})` : label });
    }
    return options;
}

// ---------------------------------------------------------------------------
// Access credentials (GET /deployments/{id}/my-access)

/**
 * accessEntries flattens the my-access answer into one entry per account.
 * `user_accounts` mirrors the app's tofu output: each value has `username`,
 * `auth` (password or key, per `type`), and an address as `url` or
 * `ip`/`port`. `team_vms` adds the team machine's address where the account
 * has none of its own.
 */
export function accessEntries(access) {
    const vms = Object.values(access?.team_vms ?? {});
    return Object.entries(access?.user_accounts ?? {}).map(([key, account]) => {
        const vm = vms[0] ?? {};
        const host = account.ip || vm.floating_ip || vm.fixed_ip || '';
        const address = account.url || vm.url || (host && account.port ? `${host}:${account.port}` : host);
        return {
            key,
            username: account.username || key,
            address,
            protocol: account.protocol || account.authtype || '',
            secret: account.auth || '',
            secretIsKey: account.type === 'ssh_key',
        };
    });
}

/**
 * accessDenied says whether a failed my-access request means "not yours": the
 * backend answers 403 for a deployment the user has no account in, and 404 for
 * one that is gone. My Access leaves those out instead of reporting an error —
 * a teacher's deployment list holds every deployment, most of them not theirs.
 */
export function accessDenied(error) {
    return error?.status === FORBIDDEN || error?.status === NOT_FOUND;
}
