import type { Api } from "@jellyfin/sdk";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import {
  AUDIOBOOK_DETAIL_BATCH_SIZE,
  AUDIOBOOK_DETAIL_FIELDS,
} from "@/constants/Audiobooks";
import {
  type Audiobook,
  lacksPartDetail,
  withPartDetail,
} from "@/utils/audiobooks/books";

/**
 * The book with its chapters and people, read from the server when it came
 * from a library list; as it is when it already has them. Throws when the
 * server does not answer.
 */
export const withBookDetail = async (
  api: Api,
  userId: string,
  book: Audiobook,
): Promise<Audiobook> =>
  lacksPartDetail(book) ? readBookParts(api, userId, book) : book;

/**
 * The book with its parts read again from the server: their detail and where
 * this account is in each. Throws when the server does not answer.
 */
export const readBookParts = async (
  api: Api,
  userId: string,
  book: Audiobook,
  /** The time limit, on the requests themselves. */
  options: { timeout?: number } = {},
): Promise<Audiobook> => {
  const ids = book.parts
    .map((part) => part.Id)
    .filter((id): id is string => !!id);
  if (ids.length === 0) return book;
  // In batches: the ids go in the address, which has a length limit.
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += AUDIOBOOK_DETAIL_BATCH_SIZE) {
    batches.push(ids.slice(i, i + AUDIOBOOK_DETAIL_BATCH_SIZE));
  }
  const answers = await Promise.all(
    batches.map((batch) =>
      getLibraryApi(api).getItems(
        {
          userId,
          ids: batch,
          fields: [...AUDIOBOOK_DETAIL_FIELDS],
          enableImageTypes: ["Primary"],
          imageTypeLimit: 1,
        },
        options,
      ),
    ),
  );
  return withPartDetail(
    book,
    answers.flatMap(({ data }) => data.Items ?? []),
  );
};
