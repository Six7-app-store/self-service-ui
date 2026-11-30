import { Link } from 'wouter';
import { useTranslation } from 'react-i18next';
import { Accordion, Anchor, Badge, Box, Divider, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { ArrowLeft } from 'lucide-react';
import { releaseNotes, versionOptions } from './api.js';
import { useApp, useRole } from './queries.jsx';
import { AppDescription } from './markdown.jsx';
import { DeployPanel } from './deploy-form.jsx';
import { AppIcon, StateView } from './shared.jsx';

/**
 * Changelog lists what changed in each version that can be deployed, from
 * the release notes in the app's repository. Everyone sees it: a student
 * wants to know what is new in their environment as much as a teacher does.
 */
function Changelog({ app }) {
    const { t, i18n } = useTranslation();
    const versions = versionOptions(app.versions, app.approvedVersions);
    if (versions.length === 0) return null;
    return (
        <Stack gap="sm">
            <Title order={2} size="h4">{t('appStore.changelog.title')}</Title>
            <Accordion variant="separated" defaultValue={versions[0].value}>
                {versions.map(({ value, prerelease }) => {
                    const { notes, title, date } = releaseNotes(app.versions, value);
                    return (
                        <Accordion.Item key={value} value={value}>
                            <Accordion.Control>
                                <Group gap="sm">
                                    <Text ff="monospace" fw={600}>{value}</Text>
                                    {title && <Text size="sm" c="dimmed">{title}</Text>}
                                    {prerelease && <Badge size="xs" color="yellow" variant="light">{t('appStore.changelog.prerelease')}</Badge>}
                                    {date && <Text size="xs" c="dimmed" ml="auto" mr="sm">{new Date(date).toLocaleDateString(i18n.language)}</Text>}
                                </Group>
                            </Accordion.Control>
                            <Accordion.Panel>
                                {notes
                                    ? <Box fz="sm"><AppDescription>{notes}</AppDescription></Box>
                                    : <Text size="sm" c="dimmed">{t('appStore.deploy.noReleaseNotes')}</Text>}
                            </Accordion.Panel>
                        </Accordion.Item>
                    );
                })}
            </Accordion>
        </Stack>
    );
}

export function AppDetail({ params }) {
    const { t } = useTranslation();
    const query = useApp(params.id);
    const { staff, loaded } = useRole();
    const app = query.data;
    // Only http(s): the link is rendered as an anchor, and the field is
    // whatever the app's author typed.
    const repository = app?.git_link && /^https?:\/\//i.test(app.git_link) ? app.git_link : null;

    return (
        <Stack gap="lg">
            <Anchor component={Link} href="/apps" size="sm">
                <Group gap={6}><ArrowLeft size={15} />{t('appStore.back')}</Group>
            </Anchor>
            <StateView query={query}>
                {app && (
                    <Paper withBorder p="xl">
                        <Stack gap="lg">
                            <Group>
                                <AppIcon app={app} size={64} />
                                <Box>
                                    <Title order={1} size="h2">{app.name}</Title>
                                    <Group mt="xs">
                                        {app.releaseTag && <Badge variant="light">{t('appStore.version')} {app.releaseTag}</Badge>}
                                        <Badge color="gray" variant="light">
                                            {t(app.is_private ? 'appStore.private' : 'appStore.public')}
                                        </Badge>
                                    </Group>
                                </Box>
                            </Group>
                            {app.description
                                ? <AppDescription>{app.description}</AppDescription>
                                : <Text c="dimmed">{t('appStore.noDescription')}</Text>}
                            {repository && (
                                <Anchor href={repository} target="_blank" rel="noopener noreferrer" size="sm">
                                    {t('appStore.repository')} ↗
                                </Anchor>
                            )}

                            {/* Nothing until the role is known: a deploy form
                                that turns into a hint a moment later is worse
                                than either alone. */}
                            {loaded && (
                                <>
                                    <Divider />
                                    <Title order={2} size="h4">{t('appStore.deploy.title')}</Title>
                                    {staff ? <DeployPanel app={app} /> : (
                                        <Stack gap="xs">
                                            <Text size="sm">{t('appStore.deploy.studentHint')}</Text>
                                            <Group gap="md">
                                                <Anchor component={Link} href="/deployments" size="sm">
                                                    {t('appStore.myEnvironments')}
                                                </Anchor>
                                                <Anchor component={Link} href="/my-access" size="sm">
                                                    {t('appStore.myAccess')}
                                                </Anchor>
                                            </Group>
                                        </Stack>
                                    )}
                                </>
                            )}

                            <Divider />
                            <Changelog app={app} />
                        </Stack>
                    </Paper>
                )}
            </StateView>
        </Stack>
    );
}
