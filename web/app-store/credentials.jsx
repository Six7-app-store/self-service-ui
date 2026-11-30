import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Badge, Box, Button, FileButton, Group, Paper, Stack, Text, TextInput, Textarea, Title } from '@mantine/core';
import { AlertCircle, CheckCircle2, FileUp, Trash2 } from 'lucide-react';
import { useCredentials, useDeleteCredentials, useSaveCredentials, useTestCredentials, useRole } from './queries.jsx';
import { ConfirmDialog, StateView } from './shared.jsx';

// What is stored, masked: the backend never sends the secret back.
function CurrentAccess({ credentials }) {
    const { t, i18n } = useTranslation();
    const [confirming, setConfirming] = useState(false);
    const test = useTestCredentials();
    const remove = useDeleteCredentials();
    const date = value => (value ? new Date(value).toLocaleString(i18n.language) : '–');
    const failed = Boolean(credentials.last_validation_error);

    return (
        <Paper withBorder p="lg">
            <Stack gap="md">
                <Group justify="space-between">
                    <Title order={2} size="h4">{t('appStore.openstack.current')}</Title>
                    <Badge color={failed ? 'red' : 'green'} variant="light"
                        leftSection={failed ? <AlertCircle size={12} /> : <CheckCircle2 size={12} />}>
                        {t(failed ? 'appStore.openstack.invalid' : 'appStore.openstack.stored')}
                    </Badge>
                </Group>
                <Stack gap={4}>
                    <Text size="sm"><Text span c="dimmed">{t('appStore.openstack.authUrl')}: </Text>{credentials.auth_url}</Text>
                    {(credentials.project_name || credentials.project_id) && (
                        <Text size="sm"><Text span c="dimmed">{t('appStore.openstack.project')}: </Text>{credentials.project_name || credentials.project_id}</Text>
                    )}
                    <Text size="sm"><Text span c="dimmed">{t('appStore.openstack.validated')}: </Text>{date(credentials.last_validated_at)}</Text>
                    {failed && <Text size="sm" c="red">{credentials.last_validation_error}</Text>}
                </Stack>
                {credentials.is_locked && (
                    <Alert color="blue" icon={<AlertCircle size={18} />}>
                        {t('appStore.openstack.locked', { count: credentials.active_deployments })}
                    </Alert>
                )}
                <Group>
                    <Button variant="light" loading={test.isPending} onClick={() => test.mutate()}>
                        {t('appStore.openstack.test')}
                    </Button>
                    <Button variant="default" c="red" leftSection={<Trash2 size={15} />} disabled={credentials.is_locked}
                        onClick={() => setConfirming(true)}>
                        {t('appStore.openstack.remove')}
                    </Button>
                </Group>
            </Stack>
            <ConfirmDialog opened={confirming} title={t('appStore.openstack.removeTitle')}
                confirmLabel={t('appStore.openstack.removeConfirm')} busy={remove.isPending}
                onClose={() => setConfirming(false)}
                onConfirm={() => remove.mutate(undefined, { onSettled: () => setConfirming(false) })}>
                <Text size="sm">{t('appStore.openstack.removeText')}</Text>
            </ConfirmDialog>
        </Paper>
    );
}

// Uploading (or pasting) a clouds.yaml — the file OpenStack's dashboard
// offers for download under "API Access".
function UploadForm({ replacing, locked }) {
    const { t } = useTranslation();
    const [yaml, setYaml] = useState('');
    const [cloud, setCloud] = useState('');
    const save = useSaveCredentials({ onSuccess: () => { setYaml(''); setCloud(''); } });
    const load = async file => { if (file) setYaml(await file.text()); };

    return (
        <Paper withBorder p="lg">
            <Stack gap="md">
                <Box>
                    <Title order={2} size="h4">{t(replacing ? 'appStore.openstack.replace' : 'appStore.openstack.add')}</Title>
                    <Text size="sm" c="dimmed" mt={4}>{t('appStore.openstack.howTo')}</Text>
                </Box>
                <Group>
                    <FileButton onChange={load} accept=".yaml,.yml,application/x-yaml,text/yaml">
                        {props => <Button {...props} variant="light" leftSection={<FileUp size={15} />}>{t('appStore.openstack.upload')}</Button>}
                    </FileButton>
                </Group>
                <Textarea label={t('appStore.openstack.yaml')} value={yaml} onChange={e => setYaml(e.currentTarget.value)}
                    autosize minRows={6} maxRows={16} styles={{ input: { fontFamily: 'monospace', fontSize: 12 } }}
                    placeholder={'clouds:\n  openstack:\n    auth:\n      auth_url: https://…\n      application_credential_id: …\n      application_credential_secret: …\n    auth_type: v3applicationcredential'} />
                <TextInput label={t('appStore.openstack.cloudName')} description={t('appStore.openstack.cloudNameHint')}
                    value={cloud} onChange={e => setCloud(e.currentTarget.value)} w={{ base: '100%', sm: 320 }} />
                {save.error && <Alert color="red" icon={<AlertCircle size={18} />} title={t('appStore.openstack.saveFailed')}>{save.error.message}</Alert>}
                {locked && <Text size="sm" c="dimmed">{t('appStore.openstack.lockedReplace')}</Text>}
                <Group>
                    <Button disabled={!yaml.trim() || locked} loading={save.isPending}
                        onClick={() => save.mutate({ cloudsYaml: yaml, cloudName: cloud })}>
                        {t('appStore.openstack.save')}
                    </Button>
                </Group>
            </Stack>
        </Paper>
    );
}

/**
 * OpenStackAccess keeps the access to the OpenStack project a teacher
 * deploys into: what is stored, a connection test, replacing and removing
 * it. Only staff deploy, so only staff get the page.
 */
export function OpenStackAccess() {
    const { t } = useTranslation();
    const { staff, loaded } = useRole();
    const query = useCredentials();

    return (
        <Stack gap="lg">
            <Box>
                <Title order={1} size="h2">{t('appStore.openstack.title')}</Title>
                <Text c="dimmed" mt={6}>{t('appStore.openstack.intro')}</Text>
            </Box>
            {loaded && !staff ? (
                <Alert color="gray" icon={<AlertCircle size={18} />}>{t('appStore.openstack.staffOnly')}</Alert>
            ) : (
                <StateView query={query}>
                    {query.data && (
                        <Stack gap="lg">
                            {query.data.has_credential && <CurrentAccess credentials={query.data} />}
                            <UploadForm replacing={query.data.has_credential} locked={query.data.is_locked} />
                        </Stack>
                    )}
                </StateView>
            )}
        </Stack>
    );
}
