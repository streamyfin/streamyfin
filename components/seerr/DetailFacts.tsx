import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import uniqBy from "lodash/uniqBy";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { useSeerr } from "@/hooks/useSeerr";
import { countryFlagEmoji } from "@/utils/seerr/countryFlag";
import { ANIME_KEYWORD_ID } from "@/utils/seerr/data";
import { formatSeerrDate, seerrLocaleTag } from "@/utils/seerr/dates";
import type { MovieDetails, TvDetails } from "@/utils/seerr/types";
import { withClassName } from "@/utils/withClassName";

interface Release {
  certification: string;
  iso_639_1?: string;
  note?: string;
  release_date: string;
  type: number;
}

const Facts: React.FC<
  { title: string; facts?: string[] | React.ReactNode[] } & ViewProps
> = ({ title, facts, ...props }) =>
  facts &&
  facts?.length > 0 && (
    // On one line, as on Seerr's site: the name on the left, what it says on
    // the right, several values stacked there.
    <View
      className='flex flex-row justify-between py-2 border-t-2 border-neutral-800'
      {...props}
    >
      <Text className='font-bold mr-4'>{title}</Text>

      <View className='flex-1 flex-col items-end'>
        {facts.map((f, idx) =>
          typeof f === "string" ? (
            <Text key={idx} className='text-right'>
              {f}
            </Text>
          ) : (
            f
          ),
        )}
      </View>
    </View>
  );

const Fact: React.FC<{ title: string; fact?: string | null } & ViewProps> = ({
  title,
  fact,
  ...props
}) => fact && <Facts title={title} facts={[fact]} {...props} />;

const DetailFacts: React.FC<
  { details?: MovieDetails | TvDetails } & ViewProps
> = ({ details, ...props }) => {
  const { seerrRegion: region, seerrLocale: locale } = useSeerr();
  const { t } = useTranslation();
  const tag = seerrLocaleTag(locale, region);

  const releases = (details as MovieDetails)?.releases?.results?.find(
    (r) => r.iso_3166_1 === region,
  )?.release_dates;

  // Release date types:
  // 1. Premiere
  // 2. Theatrical (limited)
  // 3. Theatrical
  // 4. Digital
  // 5. Physical
  // 6. TV
  const filteredReleases = useMemo(
    () =>
      uniqBy(
        releases?.filter((r: Release) => r.type > 2 && r.type < 6),
        "type",
      ),
    [releases],
  );

  const firstAirDate = useMemo(
    () => formatSeerrDate((details as TvDetails)?.firstAirDate, tag),
    [details, tag],
  );

  const nextAirDate = useMemo(() => {
    const firstAirDate = (details as TvDetails)?.firstAirDate;
    const nextAirDate = (details as TvDetails)?.nextEpisodeToAir?.airDate;
    if (nextAirDate && firstAirDate !== nextAirDate) {
      return formatSeerrDate(nextAirDate, tag);
    }
  }, [details, tag]);

  const revenue = useMemo(
    () =>
      (details as MovieDetails)?.revenue?.toLocaleString?.(tag, {
        style: "currency",
        currency: "USD",
      }),
    [details, tag],
  );

  const budget = useMemo(
    () =>
      (details as MovieDetails)?.budget?.toLocaleString?.(tag, {
        style: "currency",
        currency: "USD",
      }),
    [details, tag],
  );

  const streamingProviders = details?.watchProviders?.find(
    (provider) => provider.iso_3166_1 === region,
  )?.flatrate;

  const networks = useMemo(() => (details as TvDetails)?.networks, [details]);

  const spokenLanguage = useMemo(
    () =>
      details?.spokenLanguages.find(
        (lng) => lng.iso_639_1 === details.originalLanguage,
      )?.name,
    [details],
  );

  return (
    details && (
      <View className='px-4'>
        <Text className='text-lg font-bold mb-2'>{t("seerr.details")}</Text>
        <View className='flex flex-col justify-center' {...props}>
          <Fact
            title={t("seerr.status")}
            fact={details?.status}
            style={{ borderTopWidth: 0 }}
          />
          <Fact
            title={t("seerr.original_title")}
            fact={(details as TvDetails)?.originalName}
          />
          {details.keywords.some(
            (keyword) => keyword.id === ANIME_KEYWORD_ID,
          ) && <Fact title={t("seerr.series_type")} fact='Anime' />}
          <Facts
            title={t("seerr.release_dates")}
            facts={filteredReleases?.map?.((r: Release, idx) => (
              <View
                key={idx}
                className='flex flex-row items-center'
                style={{ gap: 8 }}
              >
                {r.type === 3 ? (
                  // Theatrical
                  <Ionicons name='ticket' size={16} color='white' />
                ) : r.type === 4 ? (
                  // Digital
                  <Ionicons name='cloud' size={16} color='white' />
                ) : (
                  // Physical
                  <MaterialCommunityIcons
                    name='record-circle-outline'
                    size={16}
                    color='white'
                  />
                )}
                <Text>{formatSeerrDate(r.release_date, tag)}</Text>
              </View>
            ))}
          />
          <Fact title={t("seerr.first_air_date")} fact={firstAirDate} />
          <Fact title={t("seerr.next_air_date")} fact={nextAirDate} />
          <Fact title={t("seerr.revenue")} fact={revenue} />
          <Fact title={t("seerr.budget")} fact={budget} />
          <Fact title={t("seerr.original_language")} fact={spokenLanguage} />
          <Facts
            title={t("seerr.production_country")}
            facts={details?.productionCountries?.map((n, idx) => {
              const flag = n.iso_3166_1 ? countryFlagEmoji(n.iso_3166_1) : null;
              return (
                <View
                  key={idx}
                  className='flex flex-row items-center'
                  style={{ gap: 8 }}
                >
                  {flag ? <Text>{flag}</Text> : null}
                  <Text>{n.name}</Text>
                </View>
              );
            })}
          />
          <Facts
            title={t("seerr.studios")}
            facts={uniqBy(details?.productionCompanies, "name")?.map(
              (n) => n.name,
            )}
          />
          <Facts
            title={t("seerr.network")}
            facts={networks?.map((n) => n.name)}
          />
          <Facts
            title={t("seerr.currently_streaming_on")}
            facts={streamingProviders?.map((s) => s.name)}
          />
        </View>
      </View>
    )
  );
};

export default withClassName(DetailFacts);
