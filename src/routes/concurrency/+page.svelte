<script>
  import { enhance } from '$app/forms';
  let { form } = $props();
  let running = $state(false);
</script>

<svelte:head><title>Concurrency cases · Trip Ledger</title></svelte:head>

<main class="experiments">
  <a href="/">← Trip Browser</a>
  <h1>Concurrency cases</h1>
  <p>Run overlapping MySQL transactions at READ COMMITTED. Case 2 creates and removes its own test trip.</p>
  <form method="POST" use:enhance={() => {
    running = true;
    return async ({ update }) => {
      try { await update({ reset: false }); } finally { running = false; }
    };
  }}>
    <label>Case
      <select name="case">
        <option value="1" selected={form?.caseNumber !== 2}>1 · Two readers</option>
        <option value="2" selected={form?.caseNumber === 2}>2 · One writer with readers</option>
      </select>
    </label>
    <label>Owning fragment
      <select name="fragment">
        <option value="node2" selected={form?.fragment !== 'node3'}>Node 2</option>
        <option value="node3" selected={form?.fragment === 'node3'}>Node 3</option>
      </select>
    </label>
    <button class="primary-button" disabled={running}>{running ? 'Running…' : 'Run case'}</button>
  </form>
  <div aria-live="polite">
    {#if !running && form?.error}<p role="alert">{form.error}</p>
    {:else if !running && form?.result}
      <h2>Case {form.caseNumber} passed</h2>
      <ol>{#each form.result.steps as step}<li>{step}</li>{/each}</ol>
    {/if}
  </div>
</main>

<style>
  .experiments { max-width: 800px; margin: 5vh auto; padding: 1.5rem; }
  a { text-decoration: underline; }
  form { display: flex; flex-wrap: wrap; align-items: end; gap: 1rem; margin: 2rem 0; }
  label { display: grid; gap: .5rem; font-weight: 600; }
  select { font: inherit; padding: .6rem; border: 1px solid var(--line); border-radius: .5rem; }
  li { margin: .6rem 0; }
</style>