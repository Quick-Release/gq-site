// A Ploi listing as Ploi pages it: 15 items unless `per_page` asks for more,
// with `links.next` to the following page. A fake that answered every item at
// once would hide a reader that only reads the first page.

export const PLOI_DEFAULT_PER_PAGE = 15;

export function ploiPage(url, items) {
  const { origin, pathname, searchParams } = new URL(url);
  const perPage = Number(searchParams.get("per_page")) || PLOI_DEFAULT_PER_PAGE;
  const page = Number(searchParams.get("page")) || 1;
  const lastPage = Math.max(1, Math.ceil(items.length / perPage));
  const pageUrl = (number) => {
    const query = new URLSearchParams(searchParams);
    query.set("page", String(number));
    return `${origin}${pathname}?${query}`;
  };
  return {
    data: items.slice((page - 1) * perPage, page * perPage),
    links: { next: page < lastPage ? pageUrl(page + 1) : null },
    meta: { current_page: page, last_page: lastPage, per_page: perPage, total: items.length },
  };
}

// `count` crontabs of other sites on the same server, enough to fill pages.
export function otherSitesCrontabs(count, firstId = 1000) {
  return Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    user: `other-${index}`,
    frequency: "* * * * *",
    command: `cd /home/other-${index}/admin.other-${index}.test/apps/cms && wp cron event run --due-now --quiet`,
  }));
}
