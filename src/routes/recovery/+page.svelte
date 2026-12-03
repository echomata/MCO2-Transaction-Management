<script>
  import { enhance } from '$app/forms';
  import { onMount, untrack } from 'svelte';

  let { data, form } = $props();
  let running = $state(false);
  let selectedCase = $state(untrack(() => String(form?.caseNumber ?? 1)));
  let selectedFragment = $state(untrack(() => form?.targetFragment ?? 'node2'));
  let selectedOp = $state(untrack(() => form?.writeOperation ?? 'UPDATE'));
  let nodeStatus = $derived(form?.result?.nodeOnlineAfter ?? data.nodeOnline);

  const selectionKey = 'mco2.recovery-selection';

  onMount(() => {
    if (form?.caseNumber) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(selectionKey) ?? '{}');
      if (['1', '2', '3', '4'].includes(saved.caseNumber)) selectedCase = saved.caseNumber;
      if (['node2', 'node3'].includes(saved.fragment)) selectedFragment = saved.fragment;
      if (['UPDATE', 'INSERT'].includes(saved.writeOperation)) selectedOp = saved.writeOperation;
    } catch {
      // The form can still run when browser storage is unavailable.
    }
  });
</script>

<svelte:head><title>Recovery cases · Trip Ledger</title></svelte:head>

<main class="experiments">
  <div class="nav-links">
    <a href="/">← Trip Browser</a>
    <a href="/concurrency">Concurrency cases</a>
  </div>
  <h1>Failure &amp; Recovery cases</h1>
  <p>Simulate Central or Fragment node failures during replication, verify shielded read failover, and replay missed writes in chronological LSN order.</p>

  <div class="status-row" aria-label="Node status">
    <span>Node 1 (Central): <strong>{nodeStatus.node1 ? 'Online' : 'Offline'}</strong></span>
    <span>Node 2 (Before Jan 17): <strong>{nodeStatus.node2 ? 'Online' : 'Offline'}</strong></span>
    <span>Node 3 (Jan 17+): <strong>{nodeStatus.node3 ? 'Online' : 'Offline'}</strong></span>
  </div>

  <form method="POST" use:enhance={({ formData }) => {
    try {
      sessionStorage.setItem(
        selectionKey,
        JSON.stringify({
          caseNumber: formData.get('case'),
          fragment: formData.get('fragment'),
          writeOperation: formData.get('writeOperation') ?? selectedOp,
        }),
      );
    } catch {
      // The bound fields still keep their values for this page.
    }
    running = true;
    return async ({ update }) => {
      try { await update({ reset: false }); } finally { running = false; }
    };
  }}>
    <label>Case
      <select name="case" bind:value={selectedCase} disabled={running}>
        <option value="1">1 · Fragment → Central write fails (Node 1 down)</option>
        <option value="2">2 · Central Node 1 recovers missed writes</option>
        <option value="3">3 · Central → Fragment write fails (Fragment down)</option>
        <option value="4">4 · Fragment recovers missed writes</option>
      </select>
    </label>
    <label>Fragment
      <select name="fragment" bind:value={selectedFragment} disabled={running}>
        <option value="node2">Node 2</option>
        <option value="node3">Node 3</option>
      </select>
    </label>
    {#if selectedCase === '1' || selectedCase === '3'}
      <label>Write op
        <select name="writeOperation" bind:value={selectedOp} disabled={running}>
          <option value="UPDATE">UPDATE</option>
          <option value="INSERT">INSERT</option>
        </select>
      </label>
    {/if}
    <button class="primary-button" disabled={running}>{running ? 'Running…' : 'Run case'}</button>
  </form>

  <div aria-live="polite">
    {#if !running && form?.error}<p role="alert">{form.error}</p>
    {:else if !running && form?.result}
      <h2>Case {form.caseNumber} completed</h2>
      <p>Node {form.targetFragment.slice(-1)} was the target fragment for this run.</p>
      <ol>{#each form.result.steps as step}<li>{step}</li>{/each}</ol>
    {/if}
  </div>
</main>

<style>
  .experiments { max-width: 800px; margin: 5vh auto; padding: 1.5rem; }
  .nav-links { display: flex; gap: 1.25rem; }
  a { text-decoration: underline; }
  .status-row { display: flex; flex-wrap: wrap; gap: 1.25rem; margin: 1rem 0; font-size: .95rem; }
  form { display: flex; flex-wrap: wrap; align-items: end; gap: 1rem; margin: 2rem 0; }
  label { display: grid; gap: .5rem; font-weight: 600; }
  select { font: inherit; padding: .6rem; border: 1px solid var(--line); border-radius: .5rem; }
  li { margin: .6rem 0; }
</style>
