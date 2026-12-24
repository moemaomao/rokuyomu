<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { getUser, isLoading } from '$lib/stores/auth.svelte';
	import { isAdmin } from '$lib/admin';
	import { auth, db } from '$lib/firebase';
	import { collection, getDocs, query, orderBy, limit } from 'firebase/firestore';
	import { isBrokenSource } from '$lib/stores/brokenSources.svelte';
	import { groupSourcesByLang, LANG_LABELS, getSourceMeta } from '$lib/utils/sourceMetadata';
	import {
		Shield,
		Eye,
		EyeOff,
		Loader2,
		Search,
		RefreshCw,
		CheckCircle2,
		XCircle,
		BookMarked,
		BookOpen,
		StickyNote,
		Activity,
		ExternalLink,
		HardDrive,
		Megaphone,
		Users,
		BarChart3,
		Trash2,
		Flag,
		Database,
		Info,
		Server,
		AlertTriangle,
		Tv,
		Clapperboard
	} from 'lucide-svelte';

	type ContentKind = 'comic' | 'novel' | 'anime' | 'movie';
	type SourceRow = {
		id: string;
		name: string;
		kind?: ContentKind;
		enabled: boolean;
		note?: string;
	};
	type HealthStatus = 'idle' | 'loading' | 'healthy' | 'empty' | 'timeout' | 'error';
	type HealthInfo = { status: HealthStatus; ms?: number; message?: string; count?: number };

	let {
		data
	}: {
		data: {
			sources: SourceRow[];
			disabledIds: string[];
			notes?: Record<string, string>;
			animeSourcesError?: string | null;
			movieSourcesError?: string | null;
			movieSourcesError?: string | null;
		};
	} = $props();

	let sources = $state<SourceRow[]>([]);
	let loading = $state(false);
	let toggling = $state<Record<string, boolean>>({});
	let errorMsg = $state('');
	let successMsg = $state('');
	let refreshedAnimeSourcesError = $state<string | null>(null);
	let refreshedMovieSourcesError = $state<string | null>(null);
	let animeSourcesError = $derived(
		refreshedAnimeSourcesError ?? data.animeSourcesError ?? ''
	);
	let movieSourcesError = $derived(
		refreshedMovieSourcesError ?? data.movieSourcesError ?? ''
	);
	let search = $state('');
	let filter = $state<'all' | 'enabled' | 'disabled' | 'reported'>('all');

	type AdminSection =
		| 'sources'
		| 'reports'
		| 'cache'
		| 'announcements'
		| 'users'
		| 'analytics'
		| 'backups'
		| 'flags'
		| 'about';

	let adminSection = $state<AdminSection>('sources');



	const ADMIN_NAV: {
		id: AdminSection;
		label: string;
		desc: string;
		icon: typeof Shield;
		ready: boolean;
	}[] = [
		{ id: 'sources', label: 'Sources', desc: 'Enable, notes, health, backups', icon: BookMarked, ready: true },
		{ id: 'reports', label: 'Reports', desc: 'User report inbox', icon: AlertTriangle, ready: true },
		{ id: 'cache', label: 'Cache', desc: 'Purge KV / Worker cache', icon: Trash2, ready: true },
		{ id: 'announcements', label: 'Announcements', desc: 'Site-wide banners', icon: Megaphone, ready: true },
		{ id: 'users', label: 'Users', desc: 'Ban & moderation', icon: Users, ready: true },
		{ id: 'analytics', label: 'Analytics', desc: 'Traffic & top sources', icon: BarChart3, ready: true },
		{ id: 'backups', label: 'Backups', desc: 'Rebuild meta snapshots', icon: HardDrive, ready: true },
		{ id: 'flags', label: 'Feature flags', desc: 'Toggle experimental features', icon: Flag, ready: true },
		{ id: 'about', label: 'About', desc: 'Admin panel info', icon: Info, ready: true }
	];

	let selectedKind = $state<ContentKind>('comic');
	let authChecked = $state(false);

	let reportCountMap = $state<Record<string, number>>({});

	let editingNoteId = $state<string | null>(null);
	let noteDraft = $state('');
	let savingNote = $state(false);

	let healthMap = $state<Record<string, HealthInfo>>({});
	let healthRunning = $state(false);
	let backupRunning = $state(false);
	let jobProgress = $state<{
		active: boolean;
		label: string;
		current: number;
		total: number;
		indeterminate: boolean;
	}>({ active: false, label: '', current: 0, total: 0, indeterminate: false });

	function startJob(label: string, total: number, indeterminate = false) {
		jobProgress = {
			active: true,
			label,
			current: 0,
			total,
			indeterminate
		};
	}
	function tickJob(current: number, label?: string) {
		jobProgress = {
			...jobProgress,
			current,
			label: label ?? jobProgress.label
		};
	}
	function endJob() {
		jobProgress = {
			active: false,
			label: '',
			current: 0,
			total: 0,
			indeterminate: false
		};
	}
	const jobPercent = $derived(
		jobProgress.indeterminate || jobProgress.total <= 0
			? 0
			: Math.min(100, Math.round((jobProgress.current / jobProgress.total) * 100))
	);

	// Reports inbox
	type ReportRow = {
		id: string;
		type?: string;
		status?: string;
		sourceId?: string | null;
		message?: string;
		url?: string;
		createdAt?: { seconds?: number } | string | null;
		uid?: string;
	};
	let reportRows = $state<ReportRow[]>([]);
	let reportsLoading = $state(false);

	// Cache purge
	let cachePrefix = $state('browse:');
	let cacheKey = $state('');
	let cacheKeys = $state<string[]>([]);
	let cacheBusy = $state(false);

	// Announcements
	type AnnItem = {
		id: string;
		message: string;
		level: 'info' | 'warning' | 'danger';
		createdAt: string;
		updatedAt: string;
	};
	let annItems = $state<AnnItem[]>([]);
	let annActiveId = $state<string | null>(null);
	let annMessage = $state('');
	let annLevel = $state<'info' | 'warning' | 'danger'>('info');
	let annBusy = $state(false);
	let annEditingId = $state<string | null>(null);

	// Users / bans
	let bannedUids = $state<string[]>([]);
	let banDraft = $state('');
	let usersBusy = $state(false);

	// Feature flags
	let featureFlags = $state<Record<string, boolean>>({});
	let flagsBusy = $state(false);

	function norm(id: string): string {
		return String(id || '')
			.toLowerCase()
			.replace(/[^a-z0-9]/g, '');
	}

	function reportCount(id: string): number {
		return reportCountMap[norm(id)] ?? 0;
	}

	function hasReport(id: string): boolean {
		return reportCount(id) > 0 || isBrokenSource(id);
	}

	$effect.pre(() => {
		if (sources.length === 0 && data?.sources?.length) {
			sources = data.sources.map((s) => ({
				...s,
				note: s.note ?? data.notes?.[s.id.toLowerCase()] ?? ''
			}));
		}
	});

	const user = $derived(getUser());
	const admin = $derived(isAdmin(user?.uid));

	const kindFiltered = $derived.by(() => {
		return sources.filter((s) => {
			const kind = s.kind ?? 'comic';
			return kind === selectedKind;
		});
	});

	const filtered = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return kindFiltered.filter((s) => {
			if (filter === 'enabled' && !s.enabled) return false;
			if (filter === 'disabled' && s.enabled) return false;
			if (filter === 'reported' && !hasReport(s.id)) return false;
			if (!q) return true;
			const note = (s.note || '').toLowerCase();
			return s.id.includes(q) || s.name.toLowerCase().includes(q) || note.includes(q);
		});
	});

	const grouped = $derived(groupSourcesByLang(filtered));

	const kindTotal = $derived(kindFiltered.length);
	const enabledCount = $derived(kindFiltered.filter((s) => s.enabled).length);
	const disabledCount = $derived(kindFiltered.filter((s) => !s.enabled).length);
	const reportedCount = $derived(kindFiltered.filter((s) => hasReport(s.id)).length);
	const kindNotesCount = $derived(kindFiltered.filter((s) => (s.note || '').trim()).length);
	const kindOpenReports = $derived(
		kindFiltered.reduce((sum, s) => sum + reportCount(s.id), 0)
	);

	onMount(() => {
		if (data?.sources?.length && sources.length === 0) {
			sources = data.sources.map((s) => ({
				...s,
				note: s.note ?? data.notes?.[s.id.toLowerCase()] ?? ''
			}));
		}
		const t = setInterval(() => {
			if (!isLoading()) {
				authChecked = true;
				clearInterval(t);
			}
		}, 80);

		loadReportCounts();
		loadAdminExtras();

		return () => {
			clearInterval(t);
		};
	});

	async function loadReportCounts() {
		if (!db) return;
		reportsLoading = true;
		try {
			const qReports = query(
				collection(db, 'reports'),
				orderBy('createdAt', 'desc'),
				limit(100)
			);
			const snap = await getDocs(qReports);
			const counts: Record<string, number> = {};
			const rows: ReportRow[] = [];
			for (const d of snap.docs) {
				const r = d.data() as ReportRow;
				rows.push({
					id: d.id,
					type: r.type,
					status: r.status || 'open',
					sourceId: r.sourceId ?? null,
					message: r.message,
					url: r.url,
					createdAt: r.createdAt,
					uid: r.uid
				});
				const isOpen =
					(r.type === 'broken_source' || r.type === 'bug') &&
					(r.status === 'open' || r.status === 'in_progress' || !r.status);
				if (isOpen && r.sourceId) {
					const key = norm(r.sourceId);
					counts[key] = (counts[key] || 0) + 1;
				}
			}
			reportRows = rows;
			reportCountMap = counts;
		} catch (e) {
			console.warn('[admin reports]', e);
		} finally {
			reportsLoading = false;
		}
	}

	async function setReportStatus(reportId: string, status: string) {
		if (!db) return;
		errorMsg = '';
		try {
			const { doc, updateDoc } = await import('firebase/firestore');
			await updateDoc(doc(db, 'reports', reportId), { status });
			reportRows = reportRows.map((r) => (r.id === reportId ? { ...r, status } : r));
			await loadReportCounts();
			successMsg = `Report ${reportId.slice(0, 8)}… → ${status}`;
			setTimeout(() => (successMsg = ''), 2500);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Update report failed';
		}
	}

	async function loadAdminExtras() {
		const token = await getIdToken();
		if (!token) return;
		const headers = { Authorization: `Bearer ${token}` };
		try {
			const [aRes, fRes, uRes] = await Promise.all([
				fetch('/api/admin/announcements', { headers }),
				fetch('/api/admin/flags', { headers }),
				fetch('/api/admin/users', { headers })
			]);
			const a = (await aRes.json()) as {
				items?: AnnItem[];
				activeId?: string | null;
				error?: string;
			};
			const f = (await fRes.json()) as { flags?: Record<string, boolean> };
			const u = (await uRes.json()) as { banned?: string[] };
			if (Array.isArray(a?.items)) {
				annItems = a.items;
				annActiveId = a.activeId ?? null;
			}
			if (f?.flags) featureFlags = f.flags;
			if (u?.banned) bannedUids = u.banned;
		} catch (e) {
			console.warn('[admin extras]', e);
		}
	}

	$effect(() => {
		if (adminSection === 'announcements' && authChecked && admin) {
			void loadAdminExtras();
		}
	});


	async function annPost(payload: Record<string, unknown>) {
		const token = await getIdToken();
		if (!token) throw new Error('Not authenticated');
		const res = await fetch('/api/admin/announcements', {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify(payload)
		});
		const body = (await res.json()) as {
			error?: string;
			items?: AnnItem[];
			activeId?: string | null;
		};
		if (!res.ok) throw new Error(body.error || res.statusText);
		if (Array.isArray(body.items)) {
			annItems = body.items;
			annActiveId = body.activeId ?? null;
		}
		return body;
	}

	async function createAnnouncement() {
		const message = annMessage.trim();
		if (!message) {
			errorMsg = 'Message required';
			return;
		}
		annBusy = true;
		errorMsg = '';
		try {
			await annPost({ action: 'create', message, level: annLevel });
			annMessage = '';
			annLevel = 'info';
			annEditingId = null;
			successMsg = 'Announcement added to list';
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Create failed';
		} finally {
			annBusy = false;
		}
	}

	async function updateAnnouncement() {
		if (!annEditingId) return;
		const message = annMessage.trim();
		if (!message) {
			errorMsg = 'Message required';
			return;
		}
		annBusy = true;
		errorMsg = '';
		try {
			await annPost({ action: 'update', id: annEditingId, message, level: annLevel });
			annMessage = '';
			annLevel = 'info';
			annEditingId = null;
			successMsg = 'Announcement updated';
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Update failed';
		} finally {
			annBusy = false;
		}
	}

	async function activateAnnouncement(id: string) {
		annBusy = true;
		errorMsg = '';
		try {
			await annPost({ action: 'activate', id });
			successMsg = 'Banner is now active on the site';
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Activate failed';
		} finally {
			annBusy = false;
		}
	}

	async function deactivateAnnouncement() {
		annBusy = true;
		errorMsg = '';
		try {
			await annPost({ action: 'deactivate' });
			successMsg = 'Banner hidden (list kept)';
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Deactivate failed';
		} finally {
			annBusy = false;
		}
	}

	async function deleteAnnouncement(id: string) {
		if (!confirm('Delete this announcement from the list?')) return;
		annBusy = true;
		errorMsg = '';
		try {
			await annPost({ action: 'delete', id });
			if (annEditingId === id) {
				annEditingId = null;
				annMessage = '';
			}
			successMsg = 'Deleted';
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Delete failed';
		} finally {
			annBusy = false;
		}
	}

	function startEditAnnouncement(item: AnnItem) {
		annEditingId = item.id;
		annMessage = item.message;
		annLevel = item.level;
	}

	function cancelEditAnnouncement() {
		annEditingId = null;
		annMessage = '';
		annLevel = 'info';
	}

	async function toggleFlag(key: string, value: boolean) {
		flagsBusy = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/flags', {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ key, value })
			});
			const body = (await res.json()) as { error?: string; flags?: Record<string, boolean> };
			if (!res.ok) throw new Error(body.error || res.statusText);
			featureFlags = body.flags || { ...featureFlags, [key]: value };
			successMsg = `Flag ${key} = ${value}`;
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Toggle flag failed';
		} finally {
			flagsBusy = false;
		}
	}

	async function banUser() {
		const uid = banDraft.trim();
		if (!uid) return;
		usersBusy = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/users', {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'ban', uid })
			});
			const body = (await res.json()) as { error?: string; banned?: string[] };
			if (!res.ok) throw new Error(body.error || res.statusText);
			bannedUids = body.banned || [];
			banDraft = '';
			successMsg = `Banned ${uid}`;
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Ban failed';
		} finally {
			usersBusy = false;
		}
	}

	async function unbanUser(uid: string) {
		usersBusy = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/users', {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'unban', uid })
			});
			const body = (await res.json()) as { error?: string; banned?: string[] };
			if (!res.ok) throw new Error(body.error || res.statusText);
			bannedUids = body.banned || [];
			successMsg = `Unbanned ${uid}`;
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Unban failed';
		} finally {
			usersBusy = false;
		}
	}

	async function listCacheKeys() {
		cacheBusy = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/cache', {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'list', prefix: cachePrefix })
			});
			const body = (await res.json()) as { error?: string; keys?: string[] };
			if (!res.ok) throw new Error(body.error || res.statusText);
			cacheKeys = body.keys || [];
			successMsg = `Listed ${cacheKeys.length} keys`;
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'List cache failed';
		} finally {
			cacheBusy = false;
		}
	}

	async function purgeCachePrefix() {
		if (!confirm(`Purge up to 100 KV keys with prefix "${cachePrefix}"?`)) return;
		cacheBusy = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/cache', {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ prefix: cachePrefix })
			});
			const body = (await res.json()) as { error?: string; keys?: string[]; deleted?: number };
			if (!res.ok) throw new Error(body.error || res.statusText);
			cacheKeys = body.keys || [];
			successMsg = `Purged ${body.deleted ?? 0} keys`;
			setTimeout(() => (successMsg = ''), 3000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Purge failed';
		} finally {
			cacheBusy = false;
		}
	}

	async function deleteCacheKey() {
		const key = cacheKey.trim();
		if (!key) return;
		cacheBusy = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/cache', {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ key })
			});
			const body = (await res.json()) as { error?: string };
			if (!res.ok) throw new Error(body.error || res.statusText);
			cacheKeys = cacheKeys.filter((k) => k !== key);
			successMsg = `Deleted ${key}`;
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Delete key failed';
		} finally {
			cacheBusy = false;
		}
	}

	async function getIdToken(): Promise<string | null> {
		const u = getUser();
		if (!u || !auth) return null;
		try {
			return await u.getIdToken(true);
		} catch {
			return null;
		}
	}

	type ApiListResponse = {
		sources?: SourceRow[];
		error?: string;
		disabledIds?: string[];
		notes?: Record<string, string>;
		animeSourcesError?: string | null;
	};

	type ApiToggleResponse = {
		ok?: boolean;
		error?: string;
		disabledIds?: string[];
		note?: string;
		notes?: Record<string, string>;
	};

	async function refresh() {
		loading = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/sources?refresh=1', {
				headers: { Authorization: `Bearer ${token}` }
			});
			const body = (await res.json()) as ApiListResponse;
			if (!res.ok) throw new Error(body.error || res.statusText);
			refreshedAnimeSourcesError = body.animeSourcesError ?? '';
			refreshedMovieSourcesError = body.movieSourcesError ?? '';
			sources = (body.sources ?? []).map((s) => ({
				...s,
				note: s.note ?? body.notes?.[s.id.toLowerCase()] ?? ''
			}));
			await loadReportCounts();
			successMsg = 'Refreshed';
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Failed to refresh';
		} finally {
			loading = false;
		}
	}

	async function toggle(sourceId: string, enabled: boolean) {
		toggling = { ...toggling, [sourceId]: true };
		errorMsg = '';
		successMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated — login ulang');
			const res = await fetch('/api/admin/sources', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ sourceId, enabled })
			});
			const body = (await res.json()) as ApiToggleResponse;
			if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`);

			sources = sources.map((s) => (s.id === sourceId ? { ...s, enabled } : s));
			successMsg = `${sourceId} → ${enabled ? 'ditampilkan' : 'disembunyikan'}`;
			setTimeout(() => (successMsg = ''), 2500);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Toggle failed';
			console.error('[admin toggle]', sourceId, e);
		} finally {
			toggling = { ...toggling, [sourceId]: false };
		}
	}

	async function bulkSet(enable: boolean) {
		const targets = filtered.filter((s) => s.enabled !== enable);
		if (targets.length === 0) return;
		if (
			!confirm(
				`${enable ? 'Show' : 'Hide'} ${targets.length} filtered source(s)?`
			)
		) {
			return;
		}

		loading = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');

			const disabled = new Set(sources.filter((s) => !s.enabled).map((s) => s.id));
			for (const t of targets) {
				if (enable) disabled.delete(t.id);
				else disabled.add(t.id);
			}

			const res = await fetch('/api/admin/sources', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ disabledIds: [...disabled] })
			});
			const body = (await res.json()) as ApiToggleResponse;
			if (!res.ok) throw new Error(body.error || res.statusText);

			const disSet = new Set((body.disabledIds ?? []).map((x) => x.toLowerCase()));
			sources = sources.map((s) => ({
				...s,
				enabled: !disSet.has(s.id.toLowerCase())
			}));
			successMsg = `Updated ${targets.length} sources`;
			setTimeout(() => (successMsg = ''), 2500);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Bulk update failed';
		} finally {
			loading = false;
		}
	}

	function openNoteEditor(s: SourceRow) {
		editingNoteId = s.id;
		noteDraft = s.note || '';
	}

	function cancelNote() {
		editingNoteId = null;
		noteDraft = '';
	}

	async function saveNote(sourceId: string) {
		savingNote = true;
		errorMsg = '';
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/sources', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ action: 'note', sourceId, note: noteDraft })
			});
			const body = (await res.json()) as ApiToggleResponse;
			if (!res.ok) throw new Error(body.error || res.statusText);

			const saved = body.note || '';
			sources = sources.map((s) => (s.id === sourceId ? { ...s, note: saved } : s));
			editingNoteId = null;
			noteDraft = '';
			successMsg = `Note saved for ${sourceId}`;
			setTimeout(() => (successMsg = ''), 2000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Save note failed';
		} finally {
			savingNote = false;
		}
	}

	async function runHealth(sourceId: string) {
		healthMap[sourceId] = { status: 'loading' };
		healthMap = { ...healthMap };
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');
			const res = await fetch('/api/admin/health', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ sourceId })
			});
			const body = (await res.json()) as {
				ok?: boolean;
				status?: HealthStatus;
				ms?: number;
				message?: string;
				count?: number;
				error?: string;
			};
			if (!res.ok && !body.status) {
				healthMap[sourceId] = {
					status: 'error',
					message: body.error || res.statusText
				};
			} else {
				healthMap[sourceId] = {
					status: (body.status as HealthStatus) || (body.ok ? 'healthy' : 'error'),
					ms: body.ms,
					message: body.message,
					count: body.count
				};
			}
			healthMap = { ...healthMap };
		} catch (e: unknown) {
			healthMap[sourceId] = {
				status: 'error',
				message: e instanceof Error ? e.message : 'Health check failed'
			};
			healthMap = { ...healthMap };
		}
	}

	async function runHealthFiltered() {
		const targets = filtered.slice(0, 15);
		if (targets.length === 0) return;
		if (!confirm(`Health-check ${targets.length} source (max 15, ~8s timeout each)?`)) return;
		healthRunning = true;
		startJob(`Health check 0/${targets.length}`, targets.length, false);
		try {
			for (let i = 0; i < targets.length; i++) {
				const s = targets[i];
				tickJob(i, `Health: ${s.name || s.id} (${i + 1}/${targets.length})`);
				await runHealth(s.id);
				tickJob(i + 1, `Health: ${s.name || s.id} (${i + 1}/${targets.length})`);
			}
			successMsg = `Health check selesai (${targets.length} source)`;
			setTimeout(() => (successMsg = ''), 2500);
		} finally {
			healthRunning = false;
			endJob();
		}
	}

	async function rebuildBackups(filteredOnly = false) {
		const targets = filteredOnly ? filtered.map((s) => s.id) : [];
		const label = filteredOnly
			? `${targets.length} source terfilter`
			: 'semua popular sources';

		if (
			!confirm(
				`Rebuild metadata backup untuk ${label}?\nScrape page 1 + tulis KV. Bisa 1–2 menit.`
			)
		) {
			return;
		}

		backupRunning = true;
		errorMsg = '';
		const jobLabel = filteredOnly
			? `Backup filtered (${targets.length} source)…`
			: 'Rebuild all backups…';
		startJob(jobLabel, filteredOnly && targets.length ? targets.length : 1, true);
		try {
			const token = await getIdToken();
			if (!token) throw new Error('Not authenticated');

			const res = await fetch('/api/admin/backup-snapshot', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify(
					filteredOnly && targets.length ? { sources: targets } : {}
				)
			});

			const body = (await res.json()) as {
				ok?: boolean;
				error?: string;
				success?: number;
				failed?: number;
				total?: number;
				results?: { sourceId: string; ok: boolean; count: number; error?: string }[];
			};

			if (!res.ok) throw new Error(body.error || res.statusText);

			const failedList = (body.results || [])
				.filter((r) => !r.ok)
				.map((r) => r.sourceId)
				.slice(0, 5);

			successMsg =
				`Backup: ${body.success ?? 0}/${body.total ?? 0} OK` +
				(body.failed
					? ` · ${body.failed} gagal${failedList.length ? ` (${failedList.join(', ')})` : ''}`
					: '');
			setTimeout(() => (successMsg = ''), 6000);
		} catch (e: unknown) {
			errorMsg = e instanceof Error ? e.message : 'Backup snapshot failed';
		} finally {
			backupRunning = false;
			endJob();
		}
	}

	function goToReports(sourceId: string) {
		goto(`/report?source=${encodeURIComponent(sourceId)}`);
	}

	function healthBadge(h: HealthInfo | undefined) {
		if (!h || h.status === 'idle') return null;
		return h;
	}

</script>

<svelte:head>
	<title>Admin — Rokuyomu</title>
</svelte:head>

<div class="mx-auto max-w-6xl p-4 md:p-6">
	{#if !authChecked || isLoading()}
		<div class="flex items-center justify-center gap-2 py-24 text-zinc-500">
			<Loader2 class="h-5 w-5 animate-spin" />
			<span class="text-sm">Checking access…</span>
		</div>
	{:else if !user || !admin}
		<div
			class="rounded-xl border border-zinc-200 bg-zinc-50 p-8 text-center dark:border-zinc-800 dark:bg-zinc-900/50"
		>
			<Shield class="mx-auto mb-3 h-10 w-10 text-zinc-400" />
			<h1 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Admin only</h1>
			<p class="mt-2 text-sm text-zinc-500">
				Log in with an admin account to access the admin panel.
			</p>
			<button
				type="button"
				class="mt-4 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
				onclick={() => goto('/')}
			>
				Back to Home
			</button>
		</div>
	{:else}
		<div class="mb-5">
			<h1 class="flex items-center gap-2 text-2xl font-bold text-zinc-900 dark:text-zinc-100">
				<Shield class="h-6 w-6 text-violet-600 dark:text-violet-400" />
				Admin
			</h1>
			<p class="mt-1 text-sm text-zinc-500">Sources, reports, cache, and site operations.</p>
		</div>

		<div class="flex flex-col gap-4 lg:flex-row lg:items-start">
			<!-- Left nav (Nyora-style) -->
			<nav
				class="w-full shrink-0 rounded-2xl border border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-950/60 lg:w-56"
				aria-label="Admin sections"
			>
				<ul class="space-y-0.5">
					{#each ADMIN_NAV as item}
						{@const Icon = item.icon}
						<li>
							<button
								type="button"
								onclick={() => (adminSection = item.id)}
								class="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm transition
									{adminSection === item.id
									? 'bg-violet-100 font-semibold text-violet-900 dark:bg-violet-950/60 dark:text-violet-200'
									: 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900'}"
							>
								<Icon class="h-4 w-4 shrink-0 opacity-80" />
								<span class="min-w-0 flex-1 truncate">{item.label}</span>
								{#if !item.ready}
									<span
										class="rounded-md bg-zinc-200 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
										>Soon</span
									>
								{/if}
							</button>
						</li>
					{/each}
				</ul>
			</nav>

			<!-- Right panel -->
			<div
				class="min-w-0 flex-1 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950/40 md:p-6"
			>
				{#if adminSection === 'sources'}
					
<div
			class="mb-6 flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800"
		>
			<div>
				<h1
					class="flex items-center gap-2 text-xl font-bold text-zinc-900 md:text-2xl dark:text-zinc-100"
				>
					<Shield class="h-6 w-6 text-violet-600 dark:text-violet-400" />
					Source Management
				</h1>
				<p class="mt-1 text-xs text-zinc-500">
					Hide source, notes, health check, backup metadata, and links to user reports.
				</p>
			</div>
			<button
				type="button"
				class="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
				onclick={refresh}
				disabled={loading}
			>
				<RefreshCw class="h-4 w-4 {loading ? 'animate-spin' : ''}" />
				Refresh
			</button>
		</div>

		<div
			class="mb-4 flex w-full max-w-md overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100 p-1 dark:border-zinc-700 dark:bg-zinc-900"
		>
			<button
				type="button"
				onclick={() => (selectedKind = 'comic')}
				class="flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition
					{selectedKind === 'comic'
					? 'bg-violet-600 text-white shadow'
					: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
			>
				<BookMarked class="h-4 w-4" />
				Comic
			</button>
			<button
				type="button"
				onclick={() => (selectedKind = 'novel')}
				class="flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition
					{selectedKind === 'novel'
					? 'bg-amber-600 text-white shadow'
					: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
			>
				<BookOpen class="h-4 w-4" />
				Novel
			</button>
			<button
				type="button"
				onclick={() => (selectedKind = 'anime')}
				class="flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition
					{selectedKind === 'anime'
					? 'bg-rose-600 text-white shadow'
					: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
			>
				<Tv class="h-4 w-4" />
				Anime
			</button>
			<button
				type="button"
				onclick={() => (selectedKind = 'movie')}
				class="flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition
					{selectedKind === 'movie'
					? 'bg-sky-600 text-white shadow'
					: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
			>
				<Clapperboard class="h-4 w-4" />
				Movie
			</button>
		</div>

		{#if selectedKind === 'anime' && animeSourcesError}
			<div
				class="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
				role="alert"
			>
				{animeSourcesError}
			</div>
		{/if}
		{#if selectedKind === 'movie' && movieSourcesError}
			<div
				class="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
				role="alert"
			>
				{movieSourcesError}
			</div>
		{/if}

		<div class="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
			<div
				class="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900/60"
			>
				<div class="text-xs text-zinc-500">
					{selectedKind === 'anime'
						? 'Anime'
						: selectedKind === 'movie'
							? 'Movie'
						: selectedKind === 'novel'
							? 'Novel'
							: 'Comic'}
				</div>
				<div class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">{kindTotal}</div>
			</div>
			<div
				class="rounded-lg border border-emerald-200/60 bg-emerald-50/50 p-3 dark:border-emerald-900/40 dark:bg-emerald-950/30"
			>
				<div class="text-xs text-emerald-600 dark:text-emerald-400">Enabled</div>
				<div class="text-lg font-semibold text-emerald-700 dark:text-emerald-300">
					{enabledCount}
				</div>
			</div>
			<div
				class="rounded-lg border border-red-200/60 bg-red-50/50 p-3 dark:border-red-900/40 dark:bg-red-950/30"
			>
				<div class="text-xs text-red-600 dark:text-red-400">Hidden</div>
				<div class="text-lg font-semibold text-red-700 dark:text-red-300">
					{disabledCount}
				</div>
			</div>
			<div
				class="rounded-lg border border-amber-200/60 bg-amber-50/80 p-3 dark:border-amber-900/40 dark:bg-amber-950/30"
			>
				<div class="text-xs text-amber-600 dark:text-amber-400">Reports open</div>
				<div class="text-lg font-semibold text-amber-700 dark:text-amber-300">
					{kindOpenReports}
				</div>
			</div>
			<div
				class="rounded-lg border border-orange-200/60 bg-orange-50/80 p-3 dark:border-orange-900/40 dark:bg-orange-950/30"
			>
				<div class="text-xs text-orange-600 dark:text-orange-400">Broken</div>
				<div class="text-lg font-semibold text-orange-700 dark:text-orange-300">
					{reportedCount}
				</div>
			</div>
			<div
				class="rounded-lg border border-sky-200/60 bg-sky-50/80 p-3 dark:border-sky-900/40 dark:bg-sky-950/30"
			>
				<div class="text-xs text-sky-600 dark:text-sky-400">Notes</div>
				<div class="text-lg font-semibold text-sky-700 dark:text-sky-300">
					{kindNotesCount}
				</div>
			</div>
		</div>

		{#if errorMsg}
			<div
				class="mb-3 flex items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300"
			>
				<XCircle class="h-4 w-4 shrink-0" />
				{errorMsg}
			</div>
		{/if}
		{#if successMsg}
			<div
				class="mb-3 flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
			>
				<CheckCircle2 class="h-4 w-4 shrink-0" />
				{successMsg}
			</div>
		{/if}

		<div class="mb-4 flex flex-wrap items-center gap-2">
			<div class="relative min-w-[200px] flex-1">
				<Search
					class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
				/>
				<input
					type="search"
					placeholder="Search id / name / note…"
					bind:value={search}
					class="w-full rounded-lg border border-zinc-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-violet-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
				/>
			</div>
			<div
				class="flex flex-wrap items-center gap-1 rounded-lg border border-zinc-200 p-0.5 dark:border-zinc-700"
			>
				{#each (['all', 'enabled', 'disabled', 'reported'] as const) as f}
					<button
						type="button"
						class="rounded-md px-2.5 py-1.5 text-xs font-medium transition
							{filter === f
							? f === 'reported'
								? 'bg-amber-600 text-white'
								: 'bg-violet-600 text-white'
							: 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'}"
						onclick={() => (filter = f)}
					>
						{f === 'all'
							? 'All'
							: f === 'enabled'
								? 'Enabled'
								: f === 'disabled'
									? 'Hidden'
									: 'Reported'}
					</button>
				{/each}
			</div>
			<button
				type="button"
				class="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
				onclick={() => bulkSet(true)}
				disabled={loading}
			>
				Enable filtered
			</button>
			<button
				type="button"
				class="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
				onclick={() => bulkSet(false)}
				disabled={loading}
			>
				Hide filtered
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-lg border border-sky-300/70 px-2.5 py-1.5 text-xs text-sky-700 hover:bg-sky-50 dark:border-sky-800 dark:text-sky-300 dark:hover:bg-sky-950/40"
				onclick={runHealthFiltered}
				disabled={loading || healthRunning || backupRunning}
			>
				<Activity class="h-3.5 w-3.5 {healthRunning ? 'animate-pulse' : ''}" />
				Health filtered
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-lg border border-violet-300/70 px-2.5 py-1.5 text-xs text-violet-700 hover:bg-violet-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/40"
				onclick={() => rebuildBackups(false)}
				disabled={loading || backupRunning || healthRunning}
				title="Scrape page 1 popular sources → tulis backup:meta:* ke KV"
			>
				<HardDrive class="h-3.5 w-3.5 {backupRunning ? 'animate-pulse' : ''}" />
				{backupRunning ? 'Rebuilding…' : 'Rebuild backups'}
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
				onclick={() => rebuildBackups(true)}
				disabled={loading || backupRunning || healthRunning || filtered.length === 0}
				title="Hanya source yang sedang terfilter"
			>
				Backup filtered
			</button>
		</div>

		{#if jobProgress.active}
			<div
				class="mb-4 overflow-hidden rounded-xl border border-violet-200/80 bg-violet-50/60 p-3 dark:border-violet-900/50 dark:bg-violet-950/30"
				role="progressbar"
				aria-valuemin="0"
				aria-valuemax={jobProgress.indeterminate ? undefined : 100}
				aria-valuenow={jobProgress.indeterminate ? undefined : jobPercent}
				aria-label={jobProgress.label}
			>
				<div class="mb-2 flex items-center justify-between gap-2 text-xs">
					<span class="flex items-center gap-1.5 font-medium text-violet-800 dark:text-violet-200">
						<Loader2 class="h-3.5 w-3.5 animate-spin" />
						{jobProgress.label}
					</span>
					{#if !jobProgress.indeterminate && jobProgress.total > 0}
						<span class="tabular-nums text-violet-600 dark:text-violet-300">
							{jobProgress.current}/{jobProgress.total} · {jobPercent}%
						</span>
					{:else}
						<span class="text-violet-500 dark:text-violet-400">Working…</span>
					{/if}
				</div>
				<div class="h-2 w-full overflow-hidden rounded-full bg-violet-200/70 dark:bg-violet-900/60">
					{#if jobProgress.indeterminate}
						<div
							class="h-full w-1/3 animate-[jobindeterminate_1.2s_ease-in-out_infinite] rounded-full bg-violet-600 dark:bg-violet-400"
						></div>
					{:else}
						<div
							class="h-full rounded-full bg-violet-600 transition-all duration-300 ease-out dark:bg-violet-400"
							style="width: {jobPercent}%"
						></div>
					{/if}
				</div>
			</div>
		{/if}

		{#if Object.keys(grouped).length === 0}
			<div class="py-12 text-center text-sm text-zinc-500">No matching sources found.</div>
		{:else}
			<div class="space-y-5">
				{#each Object.entries(grouped) as [langKey, items]}
					<section>
						<div
							class="mb-2 flex items-center gap-2 border-b border-zinc-200 pb-1.5 dark:border-zinc-800"
						>
							<span class="text-xs font-bold uppercase tracking-wider text-zinc-500">
								{LANG_LABELS[langKey] || langKey}
							</span>
							<span class="text-[10px] text-zinc-400">({items.length})</span>
						</div>
						<div
							class="overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800"
						>
							<table class="w-full text-left text-sm">
								<tbody class="divide-y divide-zinc-100 dark:divide-zinc-800/80">
									{#each items as s (s.id)}
										{@const reports = reportCount(s.id)}
										{@const broken = hasReport(s.id)}
										{@const meta = getSourceMeta(s)}
										{@const h = healthBadge(healthMap[s.id])}
										<tr
											class="bg-white transition hover:bg-zinc-50 dark:bg-zinc-950/40 dark:hover:bg-zinc-900/60
												{broken ? 'bg-amber-50/40 dark:bg-amber-950/20' : ''}"
										>
											<td class="px-3 py-2.5">
												<div class="flex flex-wrap items-center gap-2">
													<span class="fi fi-{meta.flag} rounded-sm text-sm"></span>
													<span class="font-medium text-zinc-900 dark:text-zinc-100"
														>{s.name}</span
													>
													{#if meta.isR18}
														<span
															class="rounded bg-red-600 px-1.5 py-0.5 text-[9px] font-bold text-white"
															>R18</span
														>
													{/if}
													{#if broken}
														<button
															type="button"
															class="inline-flex items-center gap-1 rounded-full border border-amber-400/60 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-600 transition hover:bg-amber-500/25 dark:border-amber-500/40 dark:text-amber-400"
															title="View report at /report"
															onclick={() => goToReports(s.id)}
														>
															<AlertTriangle class="h-3 w-3" />
															Error
															{#if reports > 0}
																<span
																	class="ml-0.5 rounded-full bg-amber-600 px-1.5 text-[9px] font-bold text-white dark:bg-amber-500"
																>
																	{reports}
																</span>
															{/if}
															<ExternalLink class="h-2.5 w-2.5 opacity-70" />
														</button>
													{/if}
													{#if h}
														<span
															class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium
																{h.status === 'healthy'
																? 'border-emerald-400/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
																: h.status === 'loading'
																	? 'border-zinc-400/40 text-zinc-500'
																	: h.status === 'empty'
																		? 'border-amber-400/50 bg-amber-500/10 text-amber-600'
																		: 'border-red-400/50 bg-red-500/10 text-red-600 dark:text-red-400'}"
															title={h.message}
														>
															{#if h.status === 'loading'}
																<Loader2 class="h-3 w-3 animate-spin" />
															{:else}
																<Activity class="h-3 w-3" />
															{/if}
															{h.status === 'loading'
																? '…'
																: h.status === 'healthy'
																	? `${h.ms}ms`
																	: h.status}
														</span>
													{/if}
												</div>
												<div class="font-mono text-xs text-zinc-500">{s.id}</div>
												{#if s.note}
													<div
														class="mt-1 flex items-start gap-1 text-xs text-sky-700 dark:text-sky-300"
													>
														<StickyNote class="mt-0.5 h-3 w-3 shrink-0" />
														<span class="line-clamp-2">{s.note}</span>
													</div>
												{/if}
												{#if editingNoteId === s.id}
													<div class="mt-2 space-y-2">
														<textarea
															bind:value={noteDraft}
															rows="2"
															maxlength="500"
															placeholder="Admin notes (domain changed, requires cookie, etc.)"
															class="w-full rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-xs outline-none focus:border-violet-500 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
														></textarea>
														<div class="flex gap-2">
															<button
																type="button"
																class="rounded-md bg-violet-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
																disabled={savingNote}
																onclick={() => saveNote(s.id)}
															>
																{savingNote ? 'Saving…' : 'Save note'}
															</button>
															<button
																type="button"
																class="rounded-md border border-zinc-300 px-2.5 py-1 text-xs dark:border-zinc-600"
																onclick={cancelNote}
															>
																Cancel
															</button>
														</div>
													</div>
												{/if}
											</td>
											<td class="w-28 px-3 py-2.5 align-top">
												{#if s.enabled}
													<span
														class="inline-flex items-center gap-1 rounded-full border border-emerald-300/60 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
													>
														<Eye class="h-3 w-3" /> Visible
													</span>
												{:else}
													<span
														class="inline-flex items-center gap-1 rounded-full border border-red-300/60 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300"
													>
														<EyeOff class="h-3 w-3" /> Hidden
													</span>
												{/if}
											</td>
											<td class="w-36 px-3 py-2.5 text-right align-top">
												<div class="flex flex-col items-end gap-1">
													<button
														type="button"
														class="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50
															{s.enabled
															? 'border border-red-300/70 text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40'
															: 'border border-emerald-300/70 text-emerald-600 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 dark:hover:bg-emerald-950/40'}"
														disabled={!!toggling[s.id] || loading}
														onclick={() => toggle(s.id, !s.enabled)}
													>
														{#if toggling[s.id]}
															<Loader2 class="h-3.5 w-3.5 animate-spin" />
														{:else if s.enabled}
															<EyeOff class="h-3.5 w-3.5" /> Hide
														{:else}
															<Eye class="h-3.5 w-3.5" /> Show
														{/if}
													</button>
													<div class="flex gap-1">
														<button
															type="button"
															class="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2 py-1 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
															title="Edit note"
															onclick={() => openNoteEditor(s)}
														>
															<StickyNote class="h-3 w-3" /> Note
														</button>
														<button
															type="button"
															class="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2 py-1 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
															title="Health check"
															disabled={healthMap[s.id]?.status === 'loading'}
															onclick={() => runHealth(s.id)}
														>
															{#if healthMap[s.id]?.status === 'loading'}
																<Loader2 class="h-3 w-3 animate-spin" />
															{:else}
																<Activity class="h-3 w-3" />
															{/if}
															Ping
														</button>
													</div>
												</div>
											</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					</section>
				{/each}
			</div>
		{/if}

		<p class="mt-4 space-y-1 text-xs text-zinc-500">
			<span class="block">
				<strong class="text-amber-600 dark:text-amber-400">ERROR</strong> = click to open
				<code class="rounded bg-zinc-100 px-1 dark:bg-zinc-800">/report?source=…</code>
			</span>
			<span class="block">
				<strong class="text-sky-600 dark:text-sky-400">Note</strong> stored in KV —
				examples: “domain changed”, “requires cookie”.
			</span>
			<span class="block">
				<strong class="text-emerald-600 dark:text-emerald-400">Ping</strong> = scraper health check
				(8s timeout).
			</span>
			<span class="block">
				<strong class="text-violet-600 dark:text-violet-400">Rebuild backups</strong> = scrape page
				1 + tulis <code class="rounded bg-zinc-100 px-1 dark:bg-zinc-800">backup:meta:*</code> ke KV.
			</span>
		</p>

				{:else if adminSection === 'reports'}
					<div class="mb-4 flex flex-wrap items-start justify-between gap-3">
						<div>
							<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Reports</h2>
							<p class="mt-1 text-sm text-zinc-500">Open user reports (Firestore, last 100).</p>
						</div>
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
							onclick={loadReportCounts}
							disabled={reportsLoading}
						>
							<RefreshCw class="h-4 w-4 {reportsLoading ? 'animate-spin' : ''}" />
							Refresh
						</button>
					</div>
					{#if errorMsg}
						<div class="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">{errorMsg}</div>
					{/if}
					{#if successMsg}
						<div class="mb-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">{successMsg}</div>
					{/if}
					{#if reportRows.length === 0}
						<p class="py-8 text-center text-sm text-zinc-500">{reportsLoading ? 'Loading…' : 'No reports found.'}</p>
					{:else}
						<div class="overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800">
							<table class="w-full text-left text-sm">
								<thead class="bg-zinc-50 text-xs uppercase text-zinc-500 dark:bg-zinc-900/60">
									<tr>
										<th class="px-3 py-2">Type</th>
										<th class="px-3 py-2">Source</th>
										<th class="px-3 py-2">Status</th>
										<th class="px-3 py-2">Message</th>
										<th class="px-3 py-2 text-right">Actions</th>
									</tr>
								</thead>
								<tbody class="divide-y divide-zinc-100 dark:divide-zinc-800/80">
									{#each reportRows as r (r.id)}
										<tr class="bg-white dark:bg-zinc-950/40">
											<td class="px-3 py-2 font-medium">{r.type || '—'}</td>
											<td class="px-3 py-2">
												{#if r.sourceId}
													<button type="button" class="text-violet-600 hover:underline dark:text-violet-400" onclick={() => goToReports(r.sourceId || '')}>{r.sourceId}</button>
												{:else}
													—
												{/if}
											</td>
											<td class="px-3 py-2">
												<span class="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase
													{r.status === 'resolved' || r.status === 'closed'
														? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
														: r.status === 'in_progress'
															? 'bg-sky-100 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300'
															: 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'}">{r.status || 'open'}</span>
											</td>
											<td class="max-w-[240px] truncate px-3 py-2 text-zinc-600 dark:text-zinc-400" title={r.message || ''}>{r.message || '—'}</td>
											<td class="px-3 py-2 text-right">
												<div class="flex justify-end gap-1">
													<button type="button" class="rounded border border-sky-300/70 px-2 py-1 text-[10px] text-sky-700 hover:bg-sky-50 dark:border-sky-800 dark:text-sky-300" onclick={() => setReportStatus(r.id, 'in_progress')}>Progress</button>
													<button type="button" class="rounded border border-emerald-300/70 px-2 py-1 text-[10px] text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300" onclick={() => setReportStatus(r.id, 'resolved')}>Resolve</button>
													<button type="button" class="rounded border border-zinc-200 px-2 py-1 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400" onclick={() => setReportStatus(r.id, 'closed')}>Close</button>
												</div>
											</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}

				{:else if adminSection === 'cache'}
					<div class="mb-4">
						<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Cache</h2>
						<p class="mt-1 text-sm text-zinc-500">List / purge Worker KV keys (max 100 per request).</p>
					</div>
					{#if errorMsg}
						<div class="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">{errorMsg}</div>
					{/if}
					{#if successMsg}
						<div class="mb-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">{successMsg}</div>
					{/if}
					<div class="mb-4 flex flex-wrap items-end gap-2">
						<label class="block min-w-[180px] flex-1 text-xs text-zinc-500">
							Prefix
							<input bind:value={cachePrefix} class="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" placeholder="browse:" />
						</label>
						<button type="button" class="rounded-lg border border-zinc-200 px-3 py-2 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800" onclick={listCacheKeys} disabled={cacheBusy}>List</button>
						<button type="button" class="rounded-lg border border-red-300/70 px-3 py-2 text-sm text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300" onclick={purgeCachePrefix} disabled={cacheBusy}>Purge prefix</button>
					</div>
					<div class="mb-4 flex flex-wrap items-end gap-2">
						<label class="block min-w-[180px] flex-1 text-xs text-zinc-500">
							Exact key
							<input bind:value={cacheKey} class="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" placeholder="browse:asura:1" />
						</label>
						<button type="button" class="rounded-lg border border-red-300/70 px-3 py-2 text-sm text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300" onclick={deleteCacheKey} disabled={cacheBusy || !cacheKey.trim()}>Delete key</button>
					</div>
					{#if cacheKeys.length}
						<ul class="max-h-64 overflow-auto rounded-xl border border-zinc-200 p-2 text-xs font-mono dark:border-zinc-800">
							{#each cacheKeys as k}
								<li class="truncate border-b border-zinc-100 px-2 py-1 dark:border-zinc-800/60">{k}</li>
							{/each}
						</ul>
					{/if}

				{:else if adminSection === 'announcements'}
					<div class="mb-4 flex flex-wrap items-start justify-between gap-3">
						<div>
							<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Announcements</h2>
							<p class="mt-1 text-sm text-zinc-500">
								Save multiple templates and choose which one is shown site-wide (KV
								<code class="text-xs">config:announcements</code>).
							</p>
						</div>
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
							onclick={loadAdminExtras}
							disabled={annBusy}
						>
							<RefreshCw class="h-4 w-4" />
							Refresh
						</button>
					</div>
					{#if errorMsg}
						<div class="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">{errorMsg}</div>
					{/if}
					{#if successMsg}
						<div class="mb-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">{successMsg}</div>
					{/if}

					<div class="mb-4 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
						<div class="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
							{annEditingId ? 'Edit announcement' : 'Add new'}
						</div>
						<label class="mb-2 block text-xs text-zinc-500">
							Level
							<select bind:value={annLevel} class="mt-1 block w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
								<option value="info">info</option>
								<option value="warning">warning</option>
								<option value="danger">danger</option>
							</select>
						</label>
						<label class="mb-3 block text-xs text-zinc-500">
							Message
							<textarea bind:value={annMessage} rows="3" class="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" placeholder="Maintenance tonight 02:00 UTC…"></textarea>
						</label>
						<div class="flex flex-wrap gap-2">
							{#if annEditingId}
								<button type="button" class="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-50" onclick={updateAnnouncement} disabled={annBusy}>
									{annBusy ? 'Saving…' : 'Update'}
								</button>
								<button type="button" class="rounded-lg border border-zinc-200 px-4 py-2 text-sm dark:border-zinc-700" onclick={cancelEditAnnouncement} disabled={annBusy}>Cancel</button>
							{:else}
								<button type="button" class="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-50" onclick={createAnnouncement} disabled={annBusy}>
									{annBusy ? 'Saving…' : 'Add to list'}
								</button>
							{/if}
						</div>
					</div>

					<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
						<h3 class="text-sm font-semibold text-zinc-800 dark:text-zinc-200">List ({annItems.length})</h3>
						<button
							type="button"
							class="rounded-lg border border-zinc-200 px-2.5 py-1 text-xs text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400"
							onclick={deactivateAnnouncement}
							disabled={annBusy || !annActiveId}
						>
							Hide banner (keep list)
						</button>
					</div>

					{#if annItems.length === 0}
						<p class="py-6 text-center text-sm text-zinc-500">No announcements yet. Add one using the form above.</p>
					{:else}
						<ul class="space-y-2">
							{#each annItems as item (item.id)}
								<li
									class="rounded-xl border px-3 py-3 transition
										{annActiveId === item.id
										? 'border-violet-400 bg-violet-50/80 dark:border-violet-700 dark:bg-violet-950/40'
										: 'border-zinc-200 dark:border-zinc-800'}"
								>
									<div class="flex flex-wrap items-start justify-between gap-2">
										<div class="min-w-0 flex-1">
											<div class="mb-1 flex flex-wrap items-center gap-2">
												<span
													class="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase
														{item.level === 'danger'
														? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
														: item.level === 'warning'
															? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
															: 'bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300'}"
												>{item.level}</span>
												{#if annActiveId === item.id}
													<span class="rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-bold text-white">ACTIVE</span>
												{/if}
											</div>
											<p class="whitespace-pre-wrap text-sm text-zinc-800 dark:text-zinc-200">{item.message}</p>
										</div>
										<div class="flex shrink-0 flex-col gap-1 sm:flex-row">
											{#if annActiveId === item.id}
												<button
													type="button"
													class="rounded-lg border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
													onclick={deactivateAnnouncement}
													disabled={annBusy}
												>
													Hide
												</button>
											{:else}
												<button
													type="button"
													class="rounded-lg border border-violet-300/70 px-2.5 py-1 text-[11px] font-medium text-violet-700 hover:bg-violet-50 dark:border-violet-800 dark:text-violet-300"
													onclick={() => activateAnnouncement(item.id)}
													disabled={annBusy}
												>
													Show
												</button>
											{/if}
											<button type="button" class="rounded-lg border border-zinc-200 px-2.5 py-1 text-[11px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400" onclick={() => startEditAnnouncement(item)} disabled={annBusy}>
												Edit
											</button>
											<button type="button" class="rounded-lg border border-red-300/70 px-2.5 py-1 text-[11px] text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400" onclick={() => deleteAnnouncement(item.id)} disabled={annBusy}>
												Delete
											</button>
										</div>
									</div>
								</li>
							{/each}
						</ul>
					{/if}

				
				{:else if adminSection === 'users'}
					<div class="mb-4">
						<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Users</h2>
						<p class="mt-1 text-sm text-zinc-500">Banned UIDs in KV (<code class="text-xs">config:banned_uids</code>). Wire client checks where needed.</p>
					</div>
					{#if errorMsg}
						<div class="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">{errorMsg}</div>
					{/if}
					{#if successMsg}
						<div class="mb-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">{successMsg}</div>
					{/if}
					<div class="mb-4 flex flex-wrap gap-2">
						<input bind:value={banDraft} placeholder="Firebase UID" class="min-w-[220px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" />
						<button type="button" class="rounded-lg border border-red-300/70 px-3 py-2 text-sm text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300" onclick={banUser} disabled={usersBusy || !banDraft.trim()}>Ban</button>
					</div>
					{#if bannedUids.length === 0}
						<p class="text-sm text-zinc-500">No banned UIDs.</p>
					{:else}
						<ul class="space-y-1">
							{#each bannedUids as uid}
								<li class="flex items-center justify-between rounded-lg border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-800">
									<span class="font-mono text-xs">{uid}</span>
									<button type="button" class="text-xs text-emerald-600 hover:underline dark:text-emerald-400" onclick={() => unbanUser(uid)} disabled={usersBusy}>Unban</button>
								</li>
							{/each}
						</ul>
					{/if}

				{:else if adminSection === 'analytics'}
					<div class="mb-4">
						<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Analytics</h2>
						<p class="mt-1 text-sm text-zinc-500">Snapshot from admin data (no external analytics yet).</p>
					</div>
					<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
						<div class="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
							<div class="text-xs text-zinc-500">Total sources</div>
							<div class="text-lg font-semibold">{sources.length}</div>
						</div>
						<div class="rounded-lg border border-emerald-200/60 bg-emerald-50/50 p-3 dark:border-emerald-900/40 dark:bg-emerald-950/30">
							<div class="text-xs text-emerald-600">Enabled</div>
							<div class="text-lg font-semibold text-emerald-700 dark:text-emerald-300">{sources.filter((s) => s.enabled).length}</div>
						</div>
						<div class="rounded-lg border border-red-200/60 bg-red-50/50 p-3 dark:border-red-900/40 dark:bg-red-950/30">
							<div class="text-xs text-red-600">Hidden</div>
							<div class="text-lg font-semibold text-red-700 dark:text-red-300">{sources.filter((s) => !s.enabled).length}</div>
						</div>
						<div class="rounded-lg border border-amber-200/60 bg-amber-50/80 p-3 dark:border-amber-900/40 dark:bg-amber-950/30">
							<div class="text-xs text-amber-600">Open reports</div>
							<div class="text-lg font-semibold text-amber-700 dark:text-amber-300">{reportRows.filter((r) => r.status === 'open' || r.status === 'in_progress' || !r.status).length}</div>
						</div>
						<div class="rounded-lg border border-sky-200/60 bg-sky-50/80 p-3 dark:border-sky-900/40 dark:bg-sky-950/30">
							<div class="text-xs text-sky-600">Notes</div>
							<div class="text-lg font-semibold text-sky-700 dark:text-sky-300">{sources.filter((s) => (s.note || '').trim()).length}</div>
						</div>
						<div class="rounded-lg border border-orange-200/60 bg-orange-50/80 p-3 dark:border-orange-900/40 dark:bg-orange-950/30">
							<div class="text-xs text-orange-600">Broken / reported</div>
							<div class="text-lg font-semibold text-orange-700 dark:text-orange-300">{sources.filter((s) => hasReport(s.id)).length}</div>
						</div>
						<div class="rounded-lg border border-violet-200/60 bg-violet-50/80 p-3 dark:border-violet-900/40 dark:bg-violet-950/30">
							<div class="text-xs text-violet-600">Banned UIDs</div>
							<div class="text-lg font-semibold text-violet-700 dark:text-violet-300">{bannedUids.length}</div>
						</div>
						<div class="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
							<div class="text-xs text-zinc-500">Comic / Novel / Anime / Movie</div>
							<div class="text-lg font-semibold">
								{sources.filter((s) => (s.kind ?? 'comic') === 'comic').length}
								/
								{sources.filter((s) => (s.kind ?? 'comic') === 'novel').length}
								/
								{sources.filter((s) => s.kind === 'anime').length}
								/
								{sources.filter((s) => s.kind === 'movie').length}
							</div>
						</div>
					</div>
					<p class="mt-4 text-xs text-zinc-400">For traffic metrics, connect Cloudflare Analytics or a custom cron counter later.</p>

				{:else if adminSection === 'flags'}
					<div class="mb-4">
						<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Feature flags</h2>
						<p class="mt-1 text-sm text-zinc-500">Remote toggles in KV (<code class="text-xs">config:feature_flags</code>).</p>
					</div>
					{#if errorMsg}
						<div class="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">{errorMsg}</div>
					{/if}
					{#if successMsg}
						<div class="mb-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">{successMsg}</div>
					{/if}
					{#if Object.keys(featureFlags).length === 0}
						<p class="text-sm text-zinc-500">No flags loaded. Open this tab while logged in as admin.</p>
					{:else}
						<ul class="space-y-2">
							{#each Object.entries(featureFlags) as [key, val]}
								<li class="flex items-center justify-between rounded-lg border border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
									<span class="font-mono text-sm">{key}</span>
									<button
										type="button"
										class="rounded-full px-3 py-1 text-xs font-semibold transition
											{val ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'}"
										onclick={() => toggleFlag(key, !val)}
										disabled={flagsBusy}
									>
										{val ? 'ON' : 'OFF'}
									</button>
								</li>
							{/each}
						</ul>
					{/if}

				{:else if adminSection === 'backups'}
					<div class="mb-4">
						<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Backups</h2>
						<p class="mt-1 text-sm text-zinc-500">
							Rebuild popular-page metadata into KV (<code class="text-xs">backup:meta:*</code>).
						</p>
					</div>
					<div class="flex flex-wrap gap-2">
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-lg border border-violet-300/70 bg-violet-50 px-3 py-2 text-sm font-medium text-violet-800 hover:bg-violet-100 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200"
							onclick={() => rebuildBackups(false)}
							disabled={loading || backupRunning || healthRunning}
						>
							<HardDrive class="h-4 w-4 {backupRunning ? 'animate-pulse' : ''}" />
							{backupRunning ? 'Rebuilding…' : 'Rebuild all backups'}
						</button>
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
							onclick={() => rebuildBackups(true)}
							disabled={loading || backupRunning || healthRunning || filtered.length === 0}
						>
							Backup filtered only
						</button>
					</div>
					{#if jobProgress.active}
						<div
							class="mt-4 overflow-hidden rounded-xl border border-violet-200/80 bg-violet-50/60 p-3 dark:border-violet-900/50 dark:bg-violet-950/30"
							role="progressbar"
							aria-label={jobProgress.label}
						>
							<div class="mb-2 flex items-center justify-between gap-2 text-xs">
								<span class="flex items-center gap-1.5 font-medium text-violet-800 dark:text-violet-200">
									<Loader2 class="h-3.5 w-3.5 animate-spin" />
									{jobProgress.label}
								</span>
								{#if !jobProgress.indeterminate && jobProgress.total > 0}
									<span class="tabular-nums text-violet-600 dark:text-violet-300">
										{jobProgress.current}/{jobProgress.total} · {jobPercent}%
									</span>
								{:else}
									<span class="text-violet-500 dark:text-violet-400">Working…</span>
								{/if}
							</div>
							<div class="h-2 w-full overflow-hidden rounded-full bg-violet-200/70 dark:bg-violet-900/60">
								{#if jobProgress.indeterminate}
									<div
										class="h-full w-1/3 animate-[jobindeterminate_1.2s_ease-in-out_infinite] rounded-full bg-violet-600 dark:bg-violet-400"
									></div>
								{:else}
									<div
										class="h-full rounded-full bg-violet-600 transition-all duration-300 ease-out dark:bg-violet-400"
										style="width: {jobPercent}%"
									></div>
								{/if}
							</div>
						</div>
					{/if}
					{#if successMsg}
						<p class="mt-3 text-sm text-emerald-600 dark:text-emerald-400">{successMsg}</p>
					{/if}
					{#if errorMsg}
						<p class="mt-3 text-sm text-red-600 dark:text-red-400">{errorMsg}</p>
					{/if}

				{:else if adminSection === 'about'}
					<div class="mb-4">
						<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">About</h2>
						<p class="mt-1 text-sm text-zinc-500">Rokuyomu admin panel</p>
					</div>
					<ul class="space-y-2 text-sm text-zinc-600 dark:text-zinc-400">
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Sources</strong> — hide/show, notes, health ping, backups</li>
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Reports</strong> — Firestore inbox + resolve/close</li>
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Cache</strong> — list/purge Worker KV by prefix or key</li>
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Announcements</strong> — site-wide banner (KV)</li>
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Users</strong> — banned UIDs (KV)</li>
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Analytics</strong> — snapshot counts from admin data</li>
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Feature flags</strong> — remote toggles (KV)</li>
						<li>• <strong class="text-zinc-800 dark:text-zinc-200">Backups</strong> — rebuild KV metadata snapshots</li>
					</ul>

				{:else}
					<!-- Coming soon panels -->
					{@const navItem = ADMIN_NAV.find((n) => n.id === adminSection)}
					<div class="flex flex-col items-center justify-center px-4 py-16 text-center">
						<div
							class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-violet-100 text-violet-600 dark:bg-violet-950/50 dark:text-violet-300"
						>
							{#if navItem}
								{@const Icon = navItem.icon}
								<Icon class="h-7 w-7" />
							{:else}
								<Server class="h-7 w-7" />
							{/if}
						</div>
						<h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
							{navItem?.label ?? 'Section'}
						</h2>
						<p class="mt-2 max-w-md text-sm text-zinc-500">
							{navItem?.desc ?? ''}
						</p>
						<span
							class="mt-4 rounded-full bg-zinc-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
						>
							Coming soon
						</span>
						<p class="mt-6 max-w-sm text-xs leading-relaxed text-zinc-400">
							{#if adminSection === 'reports'}
								Inbox for open user reports: resolve, link to source, leave admin notes.
							{:else if adminSection === 'cache'}
								Purge Worker KV by source, title, or global browse cache without redeploy.
							{:else if adminSection === 'announcements'}
								Site-wide banner for maintenance, broken sources, or feature updates.
							{:else if adminSection === 'users'}
								Ban UIDs, moderate community posts, review abuse signals.
							{:else if adminSection === 'analytics'}
								Top sources, search terms, error rates, and cron health at a glance.
							{:else if adminSection === 'flags'}
								Toggle experimental features (download modes, PWA prompts, etc.) remotely.
							{:else}
								This module is planned for a future release.
							{/if}
						</p>
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	@keyframes jobindeterminate {
		0% {
			transform: translateX(-120%);
		}
		100% {
			transform: translateX(320%);
		}
	}
</style>
