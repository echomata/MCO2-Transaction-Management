<script>
  import { invalidateAll } from '$app/navigation';
  import Icon from '#lib/components/Icon.svelte';

  let { data } = $props();
  let searching = $state(false);
  let tripDialog = $state();
  $effect(() => {
    data;
    searching = false;
  });
  let editing = $state(null);
  let draftKey = '';
  let pendingOperation = $state(null);
  let busy = $derived(pendingOperation !== null);
  let notice = $state('');
  let draft = $state({
    pickupAt: '',
    dropoffAt: '',
    pickupLocation: '',
    dropoffLocation: '',
    distance: ''
  });

  const dateFormat = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    timeZone: 'UTC'
  });
  const timeFormat = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC'
  });
  function asDate(value) {
    return new Date(value.slice(0, 19).replace(' ', 'T') + 'Z');
  }
  function duration(trip) {
    return (asDate(trip.dropoffAt).getTime() - asDate(trip.pickupAt).getTime()) / 60000;
  }
  let averageDistance = $derived(
    data.trips.length
      ? (
          data.trips.reduce((sum, trip) => sum + Number(trip.distance), 0) / data.trips.length
        ).toFixed(2)
      : null
  );
  let durations = $derived(data.trips.map(duration).filter((value) => value >= 0));
  let averageDuration = $derived(
    durations.length
      ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
      : null
  );
  let filterCount = $derived(Object.values(data.filters).filter(Boolean).length);

  function pageHref(page) {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(data.filters)) if (value) params.set(name, value);
    params.set('page', String(page));
    return `/?${params}`;
  }

  let validationMessage = $state('');

  function validTrip(form) {
    for (const input of form.querySelectorAll('input')) {
      if (!input.validity.valid) {
        validationMessage = input.labels[0].textContent + ': ' + input.validationMessage;
        input.focus();
        return false;
      }
    }

    const pickup = form.elements.namedItem('pickupAt');
    const dropoff = form.elements.namedItem('dropoffAt');
    if (fullTime('dropoffAt', dropoff.value) <= fullTime('pickupAt', pickup.value)) {
      validationMessage = 'Drop-off must be later than pickup.';
      dropoff.focus();
      return false;
    }

    validationMessage = 'Trip details are valid.';
    return true;
  }

  function fullTime(field, value) {
    const seconds = value.length === 16 ? value + ':00' : value;
    const stored = editing?.[field]?.replace(' ', 'T');
    return stored?.slice(0, 19) === seconds
      ? seconds + '.' + (stored.split('.')[1] || '').padEnd(6, '0')
      : seconds + '.000000';
  }

  async function changeTrip(operation) {
    if (busy) return;
    if (operation === 'delete' && !window.confirm('Delete trip #' + editing.tripId + '?')) return;
    pendingOperation = operation;
    validationMessage = '';
    try {
      const response = await fetch('/trips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation,
          draftKey: operation === 'create' ? draftKey : undefined,
          original: editing,
          draft:
            operation !== 'delete'
              ? {
                  pickupAt: fullTime('pickupAt', draft.pickupAt),
                  dropoffAt: fullTime('dropoffAt', draft.dropoffAt),
                  pickupLocation: Number(draft.pickupLocation),
                  dropoffLocation: Number(draft.dropoffLocation),
                  distance: String(draft.distance)
                }
              : undefined
        })
      });
      const result = await response.json();
      if (!response.ok) {
        validationMessage = result.message;
        return;
      }
      tripDialog.close();
      notice = result.message + ' The trip list updates when replication reaches Node 1.';
      await invalidateAll();
    } catch {
      if (tripDialog.open)
        validationMessage =
          operation === 'create'
            ? 'Could not confirm creation. Retry Save trip with the same details in this form.'
            : 'Could not confirm the change. Refresh before retrying.';
    } finally {
      pendingOperation = null;
    }
  }

  function submitTrip(event) {
    event.preventDefault();
    if (!busy && validTrip(event.currentTarget) && event.submitter?.value === 'save')
      changeTrip(editing ? 'edit' : 'create');
  }

  function openTrip(trip = null) {
    validationMessage = '';
    editing = trip;
    let defaultTime = '';
    if (!trip) {
      const now = new Date();
      const localTime = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
      defaultTime = localTime.toISOString().slice(0, 16) + ':00';
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      bytes[0] &= 0x3f;
      draftKey = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
    draft = trip
      ? {
          pickupAt: trip.pickupAt.slice(0, 19).replace(' ', 'T'),
          dropoffAt: trip.dropoffAt.slice(0, 19).replace(' ', 'T'),
          pickupLocation: String(trip.pickupLocation),
          dropoffLocation: String(trip.dropoffLocation),
          distance: trip.distance
        }
      : {
          pickupAt: defaultTime,
          dropoffAt: defaultTime,
          pickupLocation: '',
          dropoffLocation: '',
          distance: ''
        };
    tripDialog.showModal();
  }
</script>

<svelte:head>
  <title>Trip browser · Trip Ledger</title>
  <meta name="description" content="Browse taxi trips by pickup date and location." />
</svelte:head>

<a class="skip-link" href="#main">Skip to trip browser</a>
<div class="workspace">
  <aside class="sidebar">
    <a class="brand" href="/" aria-label="Trip Ledger home">
      <span class="brand-mark">T<span>.</span></span><span>
        trip<span class="brand-light">ledger</span>
      </span>
    </a>
    <div class="sidebar-section">WORKSPACE</div>
    <nav aria-label="Main navigation">
      <a class="nav-item active" href="/" aria-current="page">
        <Icon name="trip" /> Trip browser <span class="nav-dot"></span>
      </a>
      <a class="nav-item" href="/concurrency">Concurrency cases</a>
      <a class="nav-item" href="/recovery">Failure &amp; Recovery</a>
      <button class="nav-item" disabled={!tripDialog} onclick={() => openTrip()}>
        <Icon name="plus" /> New trip
      </button>
    </nav>
    <div class="sidebar-footer">
      <span class="footer-symbol">↗</span>
      <div>MCO2 Project<small>Transaction Management</small></div>
    </div>
  </aside>

  <div class="main-column">
    <header class="topbar">
      <span>
        Workspace <span class="breadcrumb-slash">/</span> <strong>Trip browser</strong>
      </span><span class="workspace-badge"><span></span> Taxi trip records</span>
    </header>
    <main id="main">
      <section class="page-heading" aria-labelledby="page-title">
        <div>
          <h1 id="page-title">Trip Browser</h1>
        </div>
        <button class="primary-button" disabled={!tripDialog} onclick={() => openTrip()}>
          <Icon name="plus" size={18} /> New trip
        </button>
      </section>

      {#if notice}<p role="status">{notice}</p>{/if}
      <section class="overview" aria-labelledby="trip-summary-title">
        <div class="overview-intro">
          <span class="overview-icon"><Icon name="trip" size={23} /></span>
          <div>
            <strong id="trip-summary-title">Trip Summary</strong><span>Calculated from this page only</span>
          </div>
        </div>
        <div class="metric">
          <span>Trips shown</span><strong>{data.trips.length.toString().padStart(2, '0')}</strong>
        </div>
        <div class="metric">
          <span>Average distance</span><strong>{averageDistance ?? '—'} <small>mi</small></strong>
        </div>
        <div class="metric">
          <span>Average duration</span><strong>{averageDuration ?? '—'} <small>min</small></strong>
        </div>
      </section>

      <section class="records-panel" aria-labelledby="records-title" aria-busy={searching}>
        <div class="panel-heading">
          <div>
            <h2 id="records-title">
              All trips <span class="count-badge">{data.trips.length}</span>
            </h2>
            <p>Find a trip by its pickup date or location.</p>
          </div>
          <span class="read-status">
            <span class:connected={data.connected}></span>{data.connected
              ? 'Live records'
              : 'Awaiting results'}
          </span>
        </div>
        <form class="filters" method="GET" action="/" onsubmit={() => (searching = true)}>
          <!-- Keep edits made before hydration and reset fields when the applied filters change. -->
          {#key JSON.stringify(data.filters)}
            <div class="filter-field">
              <label for="from">Pickup date from</label><input
                id="from"
                name="from"
                type="date"
                min="1000-01-01"
                max="9999-12-30"
                defaultValue={data.filters.from}
              />
            </div>
            <div class="filter-field">
              <label for="to">Pickup date to</label><input
                id="to"
                name="to"
                type="date"
                min="1000-01-01"
                max="9999-12-30"
                defaultValue={data.filters.to}
              />
            </div>
            <div class="filter-field">
              <label for="pickup">Pickup location ID</label><input
                id="pickup"
                name="pickup"
                type="number"
                min="1"
                max="2147483647"
                step="1"
                placeholder="e.g. 229"
                defaultValue={data.filters.pickup}
              />
            </div>
            <div class="filter-field">
              <label for="dropoff">Drop-off location ID</label><input
                id="dropoff"
                name="dropoff"
                type="number"
                min="1"
                max="2147483647"
                step="1"
                placeholder="e.g. 237"
                defaultValue={data.filters.dropoff}
              />
            </div>
          {/key}
          <button class="search-button" type="submit" disabled={searching}>
            <Icon name="search" size={17} />{searching ? 'Searching…' : 'Search'}
          </button>
        </form>
        <div class="results-toolbar">
          <span>
            <Icon name="filter" size={15} />{filterCount
              ? `${filterCount} active filter${filterCount === 1 ? '' : 's'}`
              : 'All pickup dates & locations'}{#if filterCount}<a href="/">Clear filters</a>{/if}
          </span><span>{data.pageSize} trips per page</span>
        </div>

        {#if data.error}
          <div class="empty-state error-state" role="alert">
            <span class="empty-icon"><Icon name="refresh" size={27} /></span>
            <h3>Let’s try that again</h3>
            <p>{data.error}</p>
            <a class="secondary-button" href={data.error.includes('Page must') ? '/' : pageHref(1)}>
              Try again
            </a>
          </div>
        {:else if data.trips.length === 0}
          <div class="empty-state">
            <span class="empty-icon"><Icon name="search" size={27} /></span>
            <h3>No trips found</h3>
            <p>Try another pickup date or location, or clear your filters.</p>
            <a class="secondary-button" href="/">Show all trips</a>
          </div>
        {:else}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to scroll the results table.) -->
          <div class="table-scroll" tabindex="0" role="region" aria-label="Taxi trip results">
            <table>
              <caption class="sr-only">Taxi trips matching the selected filters</caption><thead>
                <tr>
                  <th scope="col">Pickup</th><th scope="col">Drop-off</th><th scope="col">
                    Journey
                  </th><th scope="col" class="align-right">Distance</th><th
                    scope="col"
                    class="align-right"
                  >
                    Duration
                  </th><th scope="col"><span class="sr-only">Trip details</span></th>
                </tr>
              </thead>
              <tbody>
                {#each data.trips as trip}<tr>
                    <td>
                      <strong class="date-value">
                        {dateFormat.format(asDate(trip.pickupAt))}
                      </strong><span class="time-value">
                        {timeFormat.format(asDate(trip.pickupAt))}
                      </span>
                    </td>
                    <td>
                      <strong class="date-value">
                        {dateFormat.format(asDate(trip.dropoffAt))}
                      </strong><span class="time-value">
                        {timeFormat.format(asDate(trip.dropoffAt))}
                      </span>
                    </td>
                    <td>
                      <div class="journey">
                        <span class="location-pill">
                          <span class="pickup-dot"></span><span class="sr-only">
                            Pickup location
                          </span>{trip.pickupLocation}
                        </span><Icon name="arrow" size={16} /><span
                          class="location-pill destination"
                        >
                          <Icon name="pin" size={13} /><span class="sr-only">
                            Drop-off location
                          </span>{trip.dropoffLocation}
                        </span>
                      </div>
                    </td>
                    <td class="align-right">
                      <strong class="distance-value">
                        {Number(trip.distance).toFixed(2)}
                      </strong><span class="unit"> mi</span>
                    </td>
                    <td class="align-right duration-value">
                      {duration(trip) >= 0 ? `${Math.round(duration(trip))} min` : '—'}
                    </td>
                    <td class="row-action">
                      <button
                        class="icon-button"
                        aria-label={`View trip from location ${trip.pickupLocation} to ${trip.dropoffLocation} at ${trip.pickupAt}`}
                        disabled={!tripDialog}
                        onclick={() => openTrip(trip)}
                      >
                        <Icon name="chevron" size={18} />
                      </button>
                    </td>
                  </tr>{/each}
              </tbody>
            </table>
          </div>
        {/if}
        <div class="pagination">
          <span>
            {data.trips.length
              ? `Showing ${(data.page - 1) * data.pageSize + 1}–${(data.page - 1) * data.pageSize + data.trips.length}`
              : 'No records to display'}
          </span>
          <div>
            {#if data.page > 1}<a
                class="page-button previous"
                href={pageHref(data.page - 1)}
                aria-label="Previous page"
              >
                <Icon name="chevron" size={16} />
              </a>{:else}<button class="page-button previous" disabled aria-label="Previous page">
                <Icon name="chevron" size={16} />
              </button>{/if}<span class="current-page">Page {data.page}</span>{#if data.hasNext}<a
                class="page-button"
                href={pageHref(data.page + 1)}
                aria-label="Next page"
              >
                <Icon name="chevron" size={16} />
              </a>{:else}<button class="page-button" disabled aria-label="Next page">
                <Icon name="chevron" size={16} />
              </button>{/if}
          </div>
        </div>
        {#if data.reachedPageLimit}<p class="page-limit">
            Refine your filters to browse more results.
          </p>{/if}
      </section>
      <footer class="page-footer">
        <span>
          Trip Ledger <span class="footer-dot">·</span> A clearer view of every journey.
        </span>
      </footer>
    </main>
  </div>
</div>

<dialog
  bind:this={tripDialog}
  class="trip-dialog"
  oncancel={(event) => {
    if (busy) event.preventDefault();
  }}
  aria-labelledby="trip-dialog-title"
>
  <div class="dialog-heading">
    <div>
      <div class="eyebrow">TRIP RECORD</div>
      <h2 id="trip-dialog-title">{editing ? 'Trip details' : 'New trip'}</h2>
    </div>
    <button
      class="icon-button"
      disabled={busy}
      aria-label="Close trip form"
      onclick={() => tripDialog.close()}
    >
      <Icon name="close" />
    </button>
  </div>
  {#if editing}
    <p class="dialog-description">Trip #{editing.tripId}</p>
  {/if}
  <form novalidate onsubmit={submitTrip} oninput={() => (validationMessage = '')}>
    <p id="trip-time-format" class="trip-time-format">Time picker · Hours · Minutes · Seconds</p>
    <div class="draft-fields">
      <div class="filter-field">
        <label for="draft-pickup">Pickup date & time</label>
        <input
          id="draft-pickup"
          name="pickupAt"
          type="datetime-local"
          aria-describedby="trip-time-format"
          min="1000-01-01T00:00"
          max="9999-12-31T23:59:59"
          step="1"
          bind:value={draft.pickupAt}
          required
        />
      </div>
      <div class="filter-field">
        <label for="draft-dropoff">Drop-off date & time</label>
        <input
          id="draft-dropoff"
          name="dropoffAt"
          type="datetime-local"
          aria-describedby="trip-time-format"
          min="1000-01-01T00:00"
          max="9999-12-31T23:59:59"
          step="1"
          bind:value={draft.dropoffAt}
          required
        />
      </div>
      <div class="filter-field">
        <label for="draft-pickup-location">Pickup location ID</label><input
          id="draft-pickup-location"
          type="number"
          min="1"
          max="2147483647"
          step="1"
          bind:value={draft.pickupLocation}
          required
        />
      </div>
      <div class="filter-field">
        <label for="draft-dropoff-location">Drop-off location ID</label><input
          id="draft-dropoff-location"
          type="number"
          min="1"
          max="2147483647"
          step="1"
          bind:value={draft.dropoffLocation}
          required
        />
      </div>
      <div class="filter-field">
        <label for="draft-distance">Trip distance (miles)</label><input
          id="draft-distance"
          type="number"
          min="0"
          max="99999999.99"
          step="0.01"
          bind:value={draft.distance}
          required
        />
      </div>
    </div>
    <div role="status" aria-live="polite">
      {pendingOperation === 'delete' ? 'Deleting trip…' : busy ? 'Saving trip…' : validationMessage}
    </div>
    <div class="dialog-actions">
      <button
        type="button"
        disabled={busy}
        class="secondary-button"
        onclick={() => tripDialog.close()}
      >
        Close
      </button>
      {#if editing}
        <button
          type="button"
          disabled={busy}
          class="secondary-button"
          onclick={() => changeTrip('delete')}
        >
          Delete trip
        </button>
        <button type="submit" value="save" disabled={busy} class="primary-button">
          Save changes
        </button>
      {:else}
        <button type="submit" class="secondary-button" disabled={busy}>Validate trip</button>
        <button type="submit" value="save" class="primary-button" disabled={busy}>Save trip</button>
      {/if}
    </div>
  </form>
</dialog>
