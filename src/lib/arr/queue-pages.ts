import type { ArrQueueRecord, ArrQueueResponse } from "@/types/external-apis";

/** Records per request when reading a whole queue. */
export const QUEUE_PAGE_SIZE = 200;
/** Stop after this many pages (10,000 records) whatever totalRecords says. */
export const QUEUE_MAX_PAGES = 50;

/**
 * Read every record of an *arr queue, page by page. The plain getQueue()
 * helpers ask for one page of 50, which is fine for a dashboard glance but
 * means anything past the 50th record is never looked at.
 */
export async function fetchAllQueuePages(
  fetchPage: (page: number, pageSize: number) => Promise<ArrQueueResponse>,
): Promise<ArrQueueRecord[]> {
  const out: ArrQueueRecord[] = [];
  for (let page = 1; page <= QUEUE_MAX_PAGES; page++) {
    const res = await fetchPage(page, QUEUE_PAGE_SIZE);
    const records = res?.records ?? [];
    out.push(...records);
    const total = typeof res?.totalRecords === "number" ? res.totalRecords : out.length;
    if (records.length < QUEUE_PAGE_SIZE || out.length >= total) break;
  }
  return out;
}
