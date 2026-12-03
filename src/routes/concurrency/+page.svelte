<script>
  import { enhance } from '$app/forms';
  import { onMount, untrack } from 'svelte';

  let { form } = $props();
  let running = $state(false);
  let selectedCase = $state(untrack(() => String(form?.caseNumber ?? 1)));
  let selectedFragment = $state(untrack(() => form?.fragment ?? 'node2'));

  const selectionKey = 'mco2.concurrency-selection';

  onMount(() => {
    if (form?.caseNumber) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(selectionKey) ?? '{}');
      if (['1', '2', '3'].includes(saved.caseNumber)) selectedCase = saved.caseNumber;
      if (['node2', 'node3'].includes(saved.fragment)) selectedFragment = saved.fragment;
    } catch {
      // The form can still run when browser storage is unavailable.
    }
  });
</script>

<svelte:head><title>Concurrency cases · Trip Ledger</title></svelte:head>

<main class="experiments">
  <div class="nav-links">
    <a href="/">← Trip Browser</a>
    <a href="/recovery">Recovery cases →</a>
  </div>
  <h1>Concurrency cases</h1>
  <p>Run overlapping MySQL transactions at READ COMMITTED. Cases 2 and 3 create and remove their own test trips.</p>
  <form method="POST" use:enhance={({ formData }) => {
    try {
      const caseNumber = formData.get('case');
      const fragment = formData.get('fragment');
      sessionStorage.setItem(selectionKey, JSON.stringify({ caseNumber, fragment }));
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
        <option value="1">1 · Two readers</option>
        <option value="2">2 · One writer with readers</option>
        <option value="3">3 · Two writers</option>
      </select>
    </label>
    <label>Owning fragment
      <select name="fragment" bind:value={selectedFragment} disabled={running}>
        <option value="node2">Node 2</option>
        <option value="node3">Node 3</option>
      </select>
    </label>
    <button class="primary-button" disabled={running}>{running ? 'Running…' : 'Run case'}</button>
  </form>
  <div aria-live="polite">
    {#if !running && form?.error}<p role="alert">{form.error}</p>
    {:else if !running && form?.result}
      <h2>Case {form.caseNumber} passed</h2>
      <p>Node {form.fragment.slice(-1)} was the owning fragment for this run.</p>
      <ol>{#each form.result.steps as step}<li>{step}</li>{/each}</ol>
    {/if}
  </div>
</main>

<style>
  .experiments { max-width: 800px; margin: 5vh auto; padding: 1.5rem; }
  .nav-links { display: flex; gap: 1.25rem; }
  a { text-decoration: underline; }
  form { display: flex; flex-wrap: wrap; align-items: end; gap: 1rem; margin: 2rem 0; }
  label { display: grid; gap: .5rem; font-weight: 600; }
  select { font: inherit; padding: .6rem; border: 1px solid var(--line); border-radius: .5rem; }
  li { margin: .6rem 0; }
</style>
