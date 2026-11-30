import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { appStoreEnabled } from '/features.js';
import { useApiMutation } from '/helper/query-state.jsx';
import { useAuth } from '/providers/auth.jsx';
import { useSession } from '/providers/session.jsx';
import { createAppStoreApi, isStaff, isTransitional } from './api.js';

// How often the deployment list refreshes while something is still moving.
const POLL_MS = 15000;

// Every query key starts with this, so one invalidation reaches all of them.
const ROOT = 'app-store';

/**
 * useAppStoreApi returns the client, built once per base URL.
 *
 * A 401 means "the proxy session expired" only where there IS a proxy. With
 * the dev login there is none, and the backend refuses the dummy identity on
 * every call — reporting that as an expired session sent the browser to
 * /oauth2/start, a route the dev server does not have. In that mode the 401
 * stays an error of the query, and StateView explains it.
 */
export function useAppStoreApi() {
    const { useDummyAuth } = useAuth() ?? {};
    const { expire } = useSession();
    const baseUrl = window.appconfig?.appStoreBaseUrl || '/api/app-store';
    return useMemo(
        () => createAppStoreApi({ baseUrl, onUnauthorized: useDummyAuth ? () => {} : expire }),
        [baseUrl, useDummyAuth, expire],
    );
}

// The signed-in user decides every key: a different user must never be shown
// the previous one's cached lists.
function useUserKey() {
    const { user } = useAuth() ?? {};
    return user?.profile?.email ?? null;
}

// The App Store's own record of the user, which carries the role.
export function useMe() {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'me'],
        queryFn: ({ signal }) => api.me(signal),
        enabled: appStoreEnabled && Boolean(userKey),
        retry: false,
        staleTime: 5 * 60 * 1000,
    });
}

/**
 * useRole answers what the views need to know about the role. While it is
 * unknown (loading, failed), `staff` is false: offering a deploy button the
 * backend would refuse is worse than offering it a moment late.
 */
export function useRole() {
    const me = useMe();
    return { staff: isStaff(me.data), student: me.data?.role === 'student', loaded: me.isSuccess };
}

export function useApps() {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'apps'],
        queryFn: ({ signal }) => api.apps(signal),
        enabled: Boolean(userKey),
        retry: false,
    });
}

export function useApp(appId) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'app', appId],
        queryFn: ({ signal }) => api.app(appId, signal),
        enabled: Boolean(userKey && appId),
        retry: false,
    });
}

// Variables are read from the app's Git repository per version, which is slow
// and does not change for a given tag — hence the long staleTime.
export function useAppVariables(appId, version) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'variables', appId, version],
        queryFn: ({ signal }) => api.appVariables(appId, version, signal),
        enabled: Boolean(userKey && appId && version),
        retry: false,
        staleTime: 10 * 60 * 1000,
    });
}

/**
 * useDeployments polls only while a deployment is still changing state on its
 * own. Polling unconditionally re-fetched every page of the list every 15
 * seconds for as long as the tab was open, which for an admin is every
 * deployment there is.
 */
export function useDeployments() {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'deployments'],
        queryFn: ({ signal }) => api.deployments(signal),
        enabled: Boolean(userKey),
        retry: false,
        refetchInterval: query => (query.state.data?.some(d => isTransitional(d.status)) ? POLL_MS : false),
    });
}

// One my-access query per deployment, in the order given. My Access asks only
// for deployed ones: before that there are no machines and nothing to return.
export function useMyAccessList(deploymentIds) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQueries({
        queries: deploymentIds.map(deploymentId => ({
            queryKey: [ROOT, userKey, 'my-access', deploymentId],
            queryFn: ({ signal }) => api.myAccess(deploymentId, signal),
            enabled: Boolean(userKey),
            retry: false,
        })),
    });
}

// Errors are shown inline by the deploy form: the reasons it can fail
// (credentials missing, role) need a link next to them, not a modal.
export function useCreateDeployment({ onSuccess } = {}) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useApiMutation({
        mutationFn: body => api.createDeployment(body),
        invalidates: [[ROOT, userKey, 'deployments']],
        onSuccess,
        reportErrors: 'inline',
    });
}

/**
 * useDeployment reads one deployment with its teams and latest task, and
 * polls while it is still changing on its own (being set up, paused,
 * deleted …), so the detail page follows without a reload.
 */
export function useDeployment(deploymentId) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'deployment', deploymentId],
        queryFn: ({ signal }) => api.deployment(deploymentId, signal),
        enabled: Boolean(userKey && deploymentId),
        retry: false,
        refetchInterval: query => (isTransitional(query.state.data?.status) ? POLL_MS / 3 : false),
    });
}

// The owner's actions on a deployment. Each one refreshes the list and the
// detail; the errors (409 while something else runs, 403) show in the
// shared dialog.
function useDeploymentAction(call, deploymentId, { onSuccess } = {}) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useApiMutation({
        mutationFn: () => call(api, deploymentId),
        invalidates: [[ROOT, userKey, 'deployments'], [ROOT, userKey, 'deployment', deploymentId]],
        onSuccess,
    });
}

export const useDeleteDeployment = (deploymentId, options) =>
    useDeploymentAction((api, id) => api.deleteDeployment(id), deploymentId, options);
export const usePauseDeployment = deploymentId =>
    useDeploymentAction((api, id) => api.pauseDeployment(id), deploymentId);
export const useResumeDeployment = deploymentId =>
    useDeploymentAction((api, id) => api.resumeDeployment(id), deploymentId);

// Courses and their members, for giving students access while deploying.
// Rosters are staff data; the backend refuses them to students.
export function useCourses({ enabled = true } = {}) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'courses'],
        queryFn: ({ signal }) => api.courses(signal),
        enabled: Boolean(userKey) && enabled,
        retry: false,
        staleTime: 5 * 60 * 1000,
    });
}

export function useCourseMembers(courseId) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'course-members', courseId],
        queryFn: ({ signal }) => api.courseMembers(courseId, signal),
        enabled: Boolean(userKey && courseId),
        retry: false,
    });
}

// The user's own OpenStack project resources (images, flavors …) for one
// `@openstack` variable. The backend caches them for a minute.
export function useOsResources(osType) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'os', osType],
        queryFn: ({ signal }) => api.osResources(osType, signal),
        enabled: Boolean(userKey && osType),
        retry: false,
        staleTime: 60 * 1000,
    });
}

// The user's OpenStack access, masked (the backend never returns the secret).
export function useCredentials() {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useQuery({
        queryKey: [ROOT, userKey, 'credentials'],
        queryFn: ({ signal }) => api.credentials(signal),
        enabled: Boolean(userKey),
        retry: false,
    });
}

function useCredentialsMutation(mutationFn, options = {}) {
    const api = useAppStoreApi();
    const userKey = useUserKey();
    return useApiMutation({
        mutationFn: variables => mutationFn(api, variables),
        // Resources depend on the project the access points to.
        invalidates: [[ROOT, userKey, 'credentials'], [ROOT, userKey, 'os']],
        ...options,
    });
}

export const useSaveCredentials = options =>
    useCredentialsMutation((api, body) => api.saveCredentialsYaml(body), { reportErrors: 'inline', ...options });
export const useTestCredentials = () => useCredentialsMutation(api => api.testCredentials());
export const useDeleteCredentials = () => useCredentialsMutation(api => api.deleteCredentials());
