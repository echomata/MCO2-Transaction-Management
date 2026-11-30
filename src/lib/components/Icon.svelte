<script>
  let { name, size = 20 } = $props();
  const paths = {
    search: ['m21 21-4.3-4.3', 'M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0'],
    plus: ['M12 5v14', 'M5 12h14'],
    arrow: ['M5 12h14', 'm13 6 6 6-6 6'],
    chevron: ['m9 6 6 6-6 6'],
    close: ['m6 6 12 12', 'M18 6 6 18'],
    pin: ['M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z', 'M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0'],
    trip: [
      'M4 17h16l-2-7H6l-2 7Z',
      'M6 10l2-5h8l2 5',
      'M5 17v3',
      'M19 17v3',
      'M7 14h1',
      'M16 14h1'
    ],
    clock: ['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0', 'M12 6v6l4 2'],
    filter: ['M4 7h16', 'M7 12h10', 'M10 17h4'],
    refresh: ['M20 7v5h-5', 'M4 17v-5h5', 'M6 7a7 7 0 0 1 12-1l2 3', 'M18 17a7 7 0 0 1-12 1l-2-3']
  };
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#each paths[name] || [] as path}<path d={path} />{/each}
</svg>