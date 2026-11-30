import { useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useTranslation } from 'react-i18next';
import {
    Accordion, Alert, Anchor, Badge, Box, Button, Checkbox, FileInput, Group, Loader, MultiSelect, NumberInput,
    Paper, Radio, ScrollArea, Select, Stack, Switch, Text, TextInput, Title,
} from '@mantine/core';
import { AlertCircle, Rocket, Upload } from 'lucide-react';
import {
    FORBIDDEN, MAX_FILE_BYTES, PRECONDITION_FAILED, cleanDescription, deploymentPayload, fieldKind, initialValues,
    missingInputs, readFileForUpload, releaseNotes, resourceOptions, splitVariables, teamsFor, variableScope,
    versionOptions,
} from './api.js';
import { useAppVariables, useCourseMembers, useCourses, useCreateDeployment, useOsResources } from './queries.jsx';
import { AppDescription } from './markdown.jsx';

// More options than this get a search box above the radio buttons.
const SEARCH_FROM = 8;

// What a failed create means for the user, and where they can fix it —
// here in the portal, not in another application.
function DeployError({ error }) {
    const { t } = useTranslation();
    if (error.status === PRECONDITION_FAILED && error.reason === 'openstack_credentials_missing') {
        return (
            <Alert color="yellow" icon={<AlertCircle size={18} />} title={t('appStore.deploy.credentialsMissingTitle')}>
                <Stack gap="sm">
                    <Text size="sm">{t('appStore.deploy.credentialsMissing')}</Text>
                    <Button component={Link} href="/openstack" size="xs" variant="light" w="fit-content">
                        {t('appStore.deploy.openCredentials')}
                    </Button>
                </Stack>
            </Alert>
        );
    }
    const message = error.status === FORBIDDEN ? t('appStore.deploy.forbidden') : error.message;
    return <Alert color="red" icon={<AlertCircle size={18} />} title={t('appStore.deploy.failed')}>{message}</Alert>;
}

// The changelog entry of the chosen version, right where the version is chosen.
function VersionNotes({ versions, version }) {
    const { t, i18n } = useTranslation();
    const { notes, title, date } = releaseNotes(versions, version);
    return (
        <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
            <Group gap="xs" mb={notes ? 'xs' : 0}>
                <Text size="sm" fw={600}>{t('appStore.deploy.whatsNew', { version })}</Text>
                {title && <Text size="sm" c="dimmed">{title}</Text>}
                {date && <Text size="xs" c="dimmed" ml="auto">{new Date(date).toLocaleDateString(i18n.language)}</Text>}
            </Group>
            {notes
                ? <Box fz="sm"><AppDescription>{notes}</AppDescription></Box>
                : <Text size="sm" c="dimmed">{t('appStore.deploy.noReleaseNotes')}</Text>}
        </Paper>
    );
}

/**
 * ChoiceList is a single choice as radio buttons (or a multiple choice as
 * checkboxes), with a search box once the list gets long. Radio buttons say
 * at a glance that exactly one image, flavor … is used.
 */
function ChoiceList({ label, description, options, value, onChange, multi, required }) {
    const { t } = useTranslation();
    const [search, setSearch] = useState('');
    const needle = search.trim().toLowerCase();
    const shown = needle ? options.filter(o => o.label.toLowerCase().includes(needle)) : options;
    const items = shown.map(o => (multi
        ? <Checkbox key={o.value} value={o.value} label={o.label} />
        : <Radio key={o.value} value={o.value} label={o.label} />));
    const list = (
        <ScrollArea.Autosize mah={220} type="auto">
            <Stack gap={8} py={4}>
                {items.length ? items : <Text size="sm" c="dimmed">{t('appStore.deploy.noMatches')}</Text>}
            </Stack>
        </ScrollArea.Autosize>
    );
    return (
        <Stack gap={6}>
            {multi
                ? <Checkbox.Group label={label} description={description} value={value ?? []} onChange={onChange} withAsterisk={required}>{list}</Checkbox.Group>
                : <Radio.Group label={label} description={description} value={value || null} onChange={onChange} withAsterisk={required}>{list}</Radio.Group>}
            {options.length > SEARCH_FROM && (
                <TextInput size="xs" placeholder={t('appStore.deploy.filter')} value={search}
                    onChange={e => setSearch(e.currentTarget.value)} aria-label={t('appStore.deploy.filter')} />
            )}
        </Stack>
    );
}

// A variable that names an OpenStack resource: the user's own project's list,
// as radio buttons. If the list cannot be read, the value can still be typed.
function ResourceField({ variable, label, description, value, onChange }) {
    const { t } = useTranslation();
    const query = useOsResources(variable.osType);
    if (query.isPending) {
        return <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">{t('appStore.deploy.loadingResources', { name: label })}</Text></Group>;
    }
    if (query.isError) {
        const missing = query.error?.status === PRECONDITION_FAILED;
        return (
            <TextInput label={label} withAsterisk={variable.required}
                description={missing ? t('appStore.deploy.resourcesNeedCredentials') : t('appStore.deploy.resourcesUnavailable')}
                value={Array.isArray(value) ? value.join(', ') : value ?? ''}
                onChange={e => onChange(variable.osMulti
                    ? e.currentTarget.value.split(',').map(x => x.trim()).filter(Boolean)
                    : e.currentTarget.value)} />
        );
    }
    return (
        <ChoiceList label={label} description={description} options={resourceOptions(variable, query.data)}
            value={value} onChange={onChange} multi={Boolean(variable.osMulti)} required={variable.required} />
    );
}

function FileField({ variable, label, description, file, onChange }) {
    const { t } = useTranslation();
    const [error, setError] = useState(null);
    const accept = (variable.fileExtensions ?? []).map(ext => (ext.startsWith('.') ? ext : `.${ext}`)).join(',') || undefined;
    const choose = async picked => {
        setError(null);
        if (!picked) return onChange(null);
        if (picked.size > MAX_FILE_BYTES) {
            setError(t('appStore.deploy.fileTooLarge', { size: MAX_FILE_BYTES / 1024 / 1024 }));
            return onChange(null);
        }
        onChange(await readFileForUpload(picked));
    };
    return (
        <FileInput label={label} description={description} withAsterisk={variable.required} accept={accept} clearable
            leftSection={<Upload size={15} />} placeholder={file?.name ?? t('appStore.deploy.chooseFile')}
            onChange={choose} error={error} />
    );
}

// One variable of the chosen version, with the control that fits its type.
function VariableField({ variable, value, file, onValue, onFile, hasTeams }) {
    const { t } = useTranslation();
    const kind = fieldKind(variable);
    const scope = variableScope(variable);
    const label = (
        <Group gap={6} component="span" wrap="nowrap">
            <span>{variable.name}</span>
            {scope !== 'all' && <Badge size="xs" variant="light">{t(`appStore.deploy.scope.${scope}`)}</Badge>}
        </Group>
    );
    const text = cleanDescription(variable.description);
    const description = scope !== 'all'
        ? [text, t(hasTeams ? 'appStore.deploy.scopeSameValue' : 'appStore.deploy.scopeNeedsTeams')].filter(Boolean).join(' – ')
        : text || undefined;
    const common = { label, description, withAsterisk: variable.required };

    if (kind === 'file') return <FileField variable={variable} label={label} description={description} file={file} onChange={onFile} />;
    if (kind === 'resource') return <ResourceField variable={variable} label={label} description={description} value={value} onChange={onValue} />;
    if (kind === 'select') {
        const options = variable.allowedValues.map(v => ({ value: String(v), label: String(v) }));
        return <ChoiceList label={label} description={description} options={options} value={value} onChange={onValue} required={variable.required} />;
    }
    if (kind === 'bool') return <Switch label={label} description={description} checked={Boolean(value)} onChange={e => onValue(e.currentTarget.checked)} />;
    if (kind === 'number') {
        return <NumberInput {...common} value={value === '' ? '' : Number(value)} min={variable.minValue} max={variable.maxValue}
            onChange={v => onValue(v === '' ? '' : String(v))} />;
    }
    return (
        <TextInput {...common} value={value ?? ''} onChange={e => onValue(e.currentTarget.value)}
            placeholder={kind === 'list' ? t('appStore.deploy.listHint') : undefined} />
    );
}

/**
 * StudentPicker decides who gets access: nobody but the deploying person,
 * one environment for the chosen students together, or one per student.
 * The students come from a course; all of its students are chosen at first
 * and can be narrowed down.
 */
function StudentPicker({ mode, setMode, courseId, setCourseId, selected, setSelected, members }) {
    const { t } = useTranslation();
    const courses = useCourses({ enabled: mode !== 'none' });
    const students = (members.data ?? []).filter(m => m.role === 'student');
    const name = m => [m.firstName, m.lastName].filter(Boolean).join(' ') || m.username;
    return (
        <Stack gap="sm">
            <Radio.Group label={t('appStore.deploy.who')} value={mode} onChange={setMode}>
                <Stack gap={8} mt={6}>
                    <Radio value="none" label={t('appStore.deploy.mode.none')} description={t('appStore.deploy.mode.noneHint')} />
                    <Radio value="one" label={t('appStore.deploy.mode.one')} description={t('appStore.deploy.mode.oneHint')} />
                    <Radio value="each" label={t('appStore.deploy.mode.each')} description={t('appStore.deploy.mode.eachHint')} />
                </Stack>
            </Radio.Group>
            {mode !== 'none' && (
                <>
                    <Select label={t('appStore.deploy.course')} placeholder={t('appStore.deploy.coursePlaceholder')}
                        data={(courses.data ?? []).map(c => ({ value: String(c.courseId), label: c.name }))}
                        value={courseId} onChange={setCourseId} searchable
                        error={courses.isError ? t('appStore.deploy.coursesFailed') : undefined}
                        rightSection={courses.isPending ? <Loader size="xs" /> : undefined} />
                    {courseId && members.isPending && <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">{t('appStore.loading')}</Text></Group>}
                    {courseId && members.isError && <Text size="sm" c="red">{t('appStore.deploy.membersFailed')}</Text>}
                    {courseId && members.isSuccess && (
                        <MultiSelect label={t('appStore.deploy.students', { count: selected.length })} searchable clearable
                            data={students.map(m => ({ value: String(m.userId), label: `${name(m)} (${m.email})` }))}
                            value={selected} onChange={setSelected}
                            description={students.length === 0 ? t('appStore.deploy.noStudents') : undefined} />
                    )}
                </>
            )}
        </Stack>
    );
}

/**
 * DeployPanel creates a deployment of this app right here: version and name,
 * who gets access (no one, a course together, or one environment per
 * student), and the inputs the version asks for. Nothing hands over to the
 * other App Store. Students never see this panel — setting environments up
 * is staff work, and the backend refuses it.
 */
export function DeployPanel({ app }) {
    const { t } = useTranslation();
    const [, navigate] = useLocation();
    const versions = versionOptions(app.versions, app.approvedVersions);
    const [version, setVersion] = useState(versions[0]?.value ?? null);
    const [name, setName] = useState(app.name);
    const [mode, setMode] = useState('none');
    const [courseId, setCourseId] = useState(null);
    // What the user changed, kept per version and per course: another
    // version has other variables and starts again from its defaults, a
    // newly chosen course starts with all of its students.
    const [edits, setEdits] = useState({});
    const [uploads, setUploads] = useState({});
    const [excluded, setExcluded] = useState({});
    const variables = useAppVariables(app.appId, version);
    const members = useCourseMembers(mode !== 'none' ? courseId : null);
    const create = useCreateDeployment({
        onSuccess: created => navigate(created?.deploymentId ? `/deployments/${encodeURIComponent(created.deploymentId)}` : '/deployments'),
    });

    const defaults = useMemo(() => initialValues(variables.data), [variables.data]);
    const values = { ...defaults, ...(edits[version] ?? {}) };
    const files = uploads[version] ?? {};
    const students = useMemo(() => (members.data ?? []).filter(m => m.role === 'student'), [members.data]);
    const left = excluded[courseId] ?? [];
    const selected = students.map(m => String(m.userId)).filter(id => !left.includes(id));
    const setSelected = ids => setExcluded(prev => ({
        ...prev, [courseId]: students.map(m => String(m.userId)).filter(id => !ids.includes(id)),
    }));
    const teams = teamsFor(mode, students.filter(m => selected.includes(String(m.userId))));

    if (versions.length === 0) {
        // An empty list is either "nothing approved yet" or the backend
        // failing to reach the repository (it logs that and answers []).
        return <Text size="sm" c="dimmed">{t('appStore.deploy.noVersions')}</Text>;
    }

    const definitions = variables.data ?? [];
    const { required, optional } = splitVariables(definitions);
    const missing = variables.isSuccess ? missingInputs(definitions, values, files, teams) : [];
    const studentsMissing = mode !== 'none' && teams.length === 0;
    const ready = versions.some(item => item.value === version) && variables.isSuccess && missing.length === 0
        && !studentsMissing && name.trim() !== '';

    const field = v => (
        <VariableField key={v.name} variable={v} value={values[v.name]} file={files[v.name]} hasTeams={teams.length > 0}
            onValue={value => setEdits(prev => ({ ...prev, [version]: { ...prev[version], [v.name]: value } }))}
            onFile={file => setUploads(prev => ({ ...prev, [version]: { ...prev[version], [v.name]: file } }))} />
    );

    const submit = () => create.mutate(deploymentPayload({
        name, appId: app.appId, releaseTag: version, variables: definitions, values, files, teams,
    }));

    return (
        <Stack gap="lg">
            <Stack gap="sm">
                <Group grow align="flex-start">
                    <Select label={t('appStore.deploy.version')} data={versions} value={version}
                        onChange={setVersion} allowDeselect={false} />
                    <TextInput label={t('appStore.deploy.name')} value={name} required
                        onChange={e => setName(e.currentTarget.value)} />
                </Group>
                {version && <VersionNotes versions={app.versions} version={version} />}
            </Stack>

            <Paper withBorder p="md">
                <StudentPicker mode={mode} setMode={setMode} courseId={courseId} setCourseId={setCourseId}
                    selected={selected} setSelected={setSelected} members={members} />
            </Paper>

            {variables.isPending && (
                <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">{t('appStore.deploy.checking')}</Text></Group>
            )}
            {variables.isError && (
                <Alert color="red" icon={<AlertCircle size={18} />}>{t('appStore.deploy.variablesFailed')}</Alert>
            )}
            {variables.isSuccess && definitions.length > 0 && (
                <Paper withBorder p="md">
                    <Stack gap="md">
                        <Title order={3} size="h5">{t('appStore.deploy.settings')}</Title>
                        {required.length > 0
                            ? required.map(field)
                            : <Text size="sm" c="dimmed">{t('appStore.deploy.noRequired')}</Text>}
                        {optional.length > 0 && (
                            <Accordion variant="contained">
                                <Accordion.Item value="advanced">
                                    <Accordion.Control>{t('appStore.deploy.advanced', { count: optional.length })}</Accordion.Control>
                                    <Accordion.Panel><Stack gap="md">{optional.map(field)}</Stack></Accordion.Panel>
                                </Accordion.Item>
                            </Accordion>
                        )}
                    </Stack>
                </Paper>
            )}

            {create.error && <DeployError error={create.error} />}

            <Stack gap={6}>
                <Group>
                    <Button leftSection={<Rocket size={16} />} disabled={!ready} loading={create.isPending} onClick={submit}>
                        {t('appStore.deploy.submit')}
                    </Button>
                    <Text size="xs" c="dimmed">
                        {mode === 'none' ? t('appStore.deploy.hint') : t('appStore.deploy.hintTeams', { count: teams.length })}
                    </Text>
                </Group>
                {studentsMissing && <Text size="xs" c="orange">{t('appStore.deploy.chooseStudents')}</Text>}
                {missing.length > 0 && (
                    <Text size="xs" c="orange">
                        {t('appStore.deploy.missing', { names: missing.map(m => m.name).join(', ') })}
                        {missing.some(m => m.reason === 'needsTeams') && ` ${t('appStore.deploy.missingNeedsTeams')}`}
                    </Text>
                )}
                <Text size="xs" c="dimmed">
                    {t('appStore.deploy.credentialsHint')}{' '}
                    <Anchor component={Link} href="/openstack" size="xs">{t('appStore.openstack.nav')}</Anchor>
                </Text>
            </Stack>
        </Stack>
    );
}
