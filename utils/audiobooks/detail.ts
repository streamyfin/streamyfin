import type { Api } from "@jellyfin/sdk";
import type { ItemFields } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { AUDIOBOOK_DETAIL_BATCH_SIZE } from "@/constants/Audiobooks";
import {
  type Audiobook,
  lacksPartDetail,
  withPartDetail,
} from "@/utils/audiobooks/books";

/** The list fields: enough to group files into books and show them. */
export const AUDIOBOOK_LIST_FIELDS: ItemFields[] = [
  "ParentId",
  "SortName",
  "DateCreated",
  "Genres",
];

/** The detail fields: chapters, people, the description and the files too. */
export const AUDIOBOOK_DETAIL_FIELDS: ItemFields[] = [
  ...AUDIOBOOK_LIST_FIELDS,
  "Chapters",
  "People",
  "Overview",
  "MediaSources",
];

/**
 * The book with its chapters and people, read from the server when it came
 * from a library list; as it is when it already has them. Throws when the
 * server does not answer.
 */
export const withBookDetail = async (
  api: Api,
  userId: string,
  book: Audiobook,
): Promise<Audiobook> => {
  if (!lacksPartDetail(book)) return book;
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
      getLibraryApi(api).getItems({
        userId,
        ids: batch,
        fields: [...AUDIOBOOK_DETAIL_FIELDS],
        enableImageTypes: ["Primary"],
        imageTypeLimit: 1,
      }),
    ),
  );
  return withPartDetail(
    book,
    answers.flatMap(({ data }) => data.Items ?? []),
  );
};
