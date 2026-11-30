import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useTranslation } from 'react-i18next';
import { Anchor, Badge, Box, Button, Group, Paper, Progress, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { ArrowLeft, KeyRound, Pause, Play, Trash2 } from 'lucide-react';
import { deploymentActions, isTransitional, statusColor } from './api.js';
import { useDeleteDeployment, useDeployment, useMe, usePauseDeployment, useResumeDeployment } from './queries.jsx';
import { ConfirmDialog, StateView } from './shared.jsx';

function Fact({ label, children }) {
    return (
        <Box>
            <Text size="xs" c="dimmed">{label}</Text>
            <Text size="sm" fw={500}>{children || '–'}</Text>
        </Box>
    );
}

// Who got an environment: one row per team with its members.
function Teams({ teams }) {
    const { t } = useTranslation();
    if (!teams?.length) return <Text size="sm" c="dimmed">{t('appStore.detail.noTeams')}</Text>;
    return (
        <Table.ScrollContainer minWidth={420}>
            <Table verticalSpacing="xs">
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th>{t('appStore.detail.team')}</Table.Th>
                        <Table.Th>{t('appStore.detail.members')}</Table.Th>
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {teams.map(team => (
                        <Table.Tr key={team.teamId ?? team.name}>
                            <Table.Td><Text size="sm" fw={500}>{team.name}</Text></Table.Td>
                            <Table.Td><Text size="sm">{team.members.map(m => m.username).join(', ') || '–'}</Text></Table.Td>
                        </Table.Tr>
                    ))}
                </Table.Tbody>
            </Table>
        </Table.ScrollContainer>
    );
}

/**
 * The owner's actions — pause, resume, delete — in the portal itself.
 * Deleting asks first, with "Abbrechen" as the highlighted choice.
 */
function Actions({ deployment }) {
    const { t } = useTranslation();
    const [, navigate] = useLocation();
    const [confirming, setConfirming] = useState(false);
    const id = deployment.deploymentId;
    const remove = useDeleteDeployment(id, { onSuccess: () => navigate('/deployments') });
    const pause = usePauseDeployment(id);
    const resume = useResumeDeployment(id);
    const allowed = deploymentActions(deployment.status);
    const busy = remove.isPending || pause.isPending || resume.isPending;

    return (
        <>
            <Group gap="sm">
                {allowed.pause && (
                    <Button variant="default" leftSection={<Pause size={15} />} loading={pause.isPending} disabled={busy}
                        onClick={() => pause.mutate()}>
                        {t('appStore.detail.pause')}
                    </Button>
                )}
                {allowed.resume && (
                    <Button variant="default" leftSection={<Play size={15} />} loading={resume.isPending} disabled={busy}
                        onClick={() => resume.mutate()}>
                        {t('appStore.detail.resume')}
                    </Button>
                )}
                {allowed.remove && (
                    <Button variant="default" c="red" leftSection={<Trash2 size={15} />} disabled={busy}
                        onClick={() => setConfirming(true)}>
                        {t('appStore.detail.delete')}
                    </Button>
                )}
            </Group>
            <ConfirmDialog opened={confirming} title={t('appStore.detail.deleteTitle')}
                confirmLabel={t('appStore.detail.deleteConfirm')} busy={remove.isPending}
                onClose={() => setConfirming(false)} onConfirm={() => remove.mutate()}>
                <Text size="sm">{t('appStore.detail.deleteText', { name: deployment.name })}</Text>
            </ConfirmDialog>
        </>
    );
}

/**
 * DeploymentDetail shows one environment: status (following it while it is
 * being set up), version, who has access, and — for its owner — the actions.
 * Credentials stay in one place, My Access.
 */
export function DeploymentDetail({ params }) {
    const { t, i18n } = useTranslation();
    const query = useDeployment(params.id);
    const me = useMe();
    const d = query.data;
    // Pausing and deleting is the owner's (or an admin's); the backend
    // enforces it, the page only stops offering what it would refuse.
    const canOperate = Boolean(d && me.data && (me.data.role === 'admin' || String(me.data.userId) === String(d.userId)));
    const task = d?.latest_task;
    const date = value => (value ? new Date(value).toLocaleString(i18n.language) : null);

    return (
        <Stack gap="lg">
            <Anchor component={Link} href="/deployments" size="sm">
                <Group gap={6}><ArrowLeft size={15} />{t('appStore.detail.back')}</Group>
            </Anchor>
            <StateView query={query}>
                {d && (
                    <Stack gap="lg">
                        <Paper withBorder p="xl">
                            <Stack gap="lg">
                                <Group justify="space-between" align="flex-start">
                                    <Box>
                                        <Title order={1} size="h2">{d.name}</Title>
                                        {d.app?.name && (
                                            <Anchor component={Link} href={`/apps/${encodeURIComponent(d.appId)}`} size="sm">{d.app.name}</Anchor>
                                        )}
                                    </Box>
                                    <Badge size="lg" variant="light" color={statusColor(d.status)}>
                                        {d.status ? t(`appStore.statuses.${d.status}`, { defaultValue: d.status }) : t('appStore.statusUnknown')}
                                    </Badge>
                                </Group>

                                {isTransitional(d.status) && (
                                    <Stack gap={4}>
                                        <Progress value={task?.progress_pct ?? 5} animated />
                                        <Text size="xs" c="dimmed">
                                            {task?.current_phase
                                                ? t('appStore.detail.phase', { phase: task.current_phase })
                                                : t('appStore.detail.working')}
                                        </Text>
                                    </Stack>
                                )}

                                <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }}>
                                    <Fact label={t('appStore.version')}>{d.releaseTag}</Fact>
                                    <Fact label={t('appStore.created')}>{date(d.created_at)}</Fact>
                                    <Fact label={t('appStore.detail.owner')}>{d.user?.username}</Fact>
                                    <Fact label={t('appStore.detail.lastAction')}>
                                        {task ? `${t(`appStore.detail.taskTypes.${task.type}`, { defaultValue: task.type })} · ${date(task.finished_at || task.started_at || task.created_at)}` : null}
                                    </Fact>
                                </SimpleGrid>

                                <Group justify="space-between">
                                    <Button component={Link} href="/my-access" variant="light" leftSection={<KeyRound size={15} />}>
                                        {t('appStore.access.show')}
                                    </Button>
                                    {canOperate && <Actions deployment={d} />}
                                </Group>
                            </Stack>
                        </Paper>

                        <Paper withBorder p="lg">
                            <Stack gap="sm">
                                <Title order={2} size="h4">{t('appStore.detail.access')}</Title>
                                <Teams teams={d.teams} />
                            </Stack>
                        </Paper>
                    </Stack>
                )}
            </StateView>
        </Stack>
    );
}
