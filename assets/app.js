(() => {
  const root = document.documentElement;
  const toggle = document.querySelector('[data-theme-toggle]');
  const syncThemeButton = () => {
    const dark = root.dataset.theme === 'dark';
    if (!toggle) return;
    toggle.setAttribute('aria-label', dark ? '切换到浅色模式' : '切换到深色模式');
    toggle.setAttribute('aria-pressed', String(dark));
    toggle.querySelector('span').textContent = dark ? '浅色' : '深色';
  };
  syncThemeButton();
  toggle?.addEventListener('click', () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('quiet-notes-theme', root.dataset.theme); } catch {}
    syncThemeButton();
  });

  const search = document.querySelector('[data-search]');
  const allBtn = document.querySelector('[data-view-all]');
  const categoriesBtn = document.querySelector('[data-view-categories]');
  const categoryGrid = document.querySelector('[data-category-grid]');
  const categoryBar = document.querySelector('[data-category-bar]');
  const activeCategoryEl = document.querySelector('[data-active-category]');
  const backCategoriesBtn = document.querySelector('[data-back-categories]');
  const categoryCards = [...document.querySelectorAll('.category-card[data-category]')];
  const cards = [...document.querySelectorAll('[data-post]')];
  const count = document.querySelector('[data-result-count]');
  const empty = document.querySelector('[data-empty]');

  const params = new URLSearchParams(location.search);
  const initialCat = params.get('category');
  let mode = 'all'; // 'all' | 'categories' | 'category'
  let category = '全部';
  if (initialCat && categoryCards.some(btn => btn.dataset.category === initialCat)) {
    mode = 'category';
    category = initialCat;
  } else if (params.get('view') === 'categories') {
    mode = 'categories';
  }

  const syncUrl = () => {
    const url = new URL(location.href);
    url.searchParams.delete('category');
    url.searchParams.delete('view');
    if (mode === 'categories') url.searchParams.set('view', 'categories');
    else if (mode === 'category') url.searchParams.set('category', category);
    history.replaceState(null, '', url);
  };

  const renderList = () => {
    if (allBtn) allBtn.setAttribute('aria-pressed', String(mode === 'all'));
    if (categoriesBtn) categoriesBtn.setAttribute('aria-pressed', String(mode !== 'all'));

    if (mode === 'categories') {
      if (categoryGrid) categoryGrid.hidden = false;
      if (categoryBar) categoryBar.hidden = true;
      cards.forEach(card => { card.hidden = true; });
      if (empty) empty.hidden = true;
      if (count) count.textContent = `${categoryCards.length} 个分类`;
      return;
    }

    if (categoryGrid) categoryGrid.hidden = true;
    if (categoryBar) categoryBar.hidden = mode !== 'category';
    if (activeCategoryEl && mode === 'category') activeCategoryEl.textContent = category;

    const query = (search?.value || '').trim().toLocaleLowerCase();
    let visible = 0;
    cards.forEach(card => {
      const matches = (mode === 'all' || card.dataset.postCategory === category)
        && card.dataset.search.toLocaleLowerCase().includes(query);
      card.hidden = !matches;
      visible += Number(matches);
    });
    if (count) count.textContent = `${visible} 篇文章`;
    if (empty) empty.hidden = visible !== 0;
  };

  allBtn?.addEventListener('click', () => {
    mode = 'all';
    category = '全部';
    syncUrl();
    renderList();
  });
  categoriesBtn?.addEventListener('click', () => {
    mode = 'categories';
    category = '全部';
    if (search) search.value = '';
    syncUrl();
    renderList();
  });
  backCategoriesBtn?.addEventListener('click', () => {
    mode = 'categories';
    category = '全部';
    if (search) search.value = '';
    syncUrl();
    renderList();
  });
  categoryCards.forEach(btn => btn.addEventListener('click', () => {
    mode = 'category';
    category = btn.dataset.category;
    syncUrl();
    renderList();
  }));
  search?.addEventListener('input', () => {
    if (mode === 'categories' && search.value.trim()) {
      mode = 'all';
      category = '全部';
      syncUrl();
    }
    renderList();
  });
  if (cards.length) renderList();
  document.querySelector('[data-reset-search]')?.addEventListener('click', () => {
    if (search) search.value = '';
    mode = 'all';
    category = '全部';
    syncUrl();
    renderList();
    search?.focus();
  });

  const progress = document.querySelector('[data-reading-progress]');
  if (progress) {
    const updateProgress = () => {
      const distance = document.documentElement.scrollHeight - innerHeight;
      progress.style.transform = `scaleX(${distance > 0 ? Math.min(1, scrollY / distance) : 1})`;
    };
    addEventListener('scroll', updateProgress, {passive: true});
    addEventListener('resize', updateProgress);
    updateProgress();
  }
  const headings = [...document.querySelectorAll('d-article h2[id]')];
  const tocLinks = [...document.querySelectorAll('.toc a')];
  if (headings.length && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      const current = entries.find(entry => entry.isIntersecting);
      if (!current) return;
      tocLinks.forEach(link => {
        if (decodeURIComponent(link.hash.slice(1)) === current.target.id) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    }, {rootMargin: '-5% 0px -70% 0px'});
    headings.forEach(heading => observer.observe(heading));
  }
})();
