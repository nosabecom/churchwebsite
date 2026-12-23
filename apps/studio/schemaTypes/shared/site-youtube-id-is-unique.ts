import type {CustomValidator} from 'sanity'

const apiVersion = '2026-08-01'

export const isYoutubeIdUniqueWithinSite: CustomValidator<string | undefined> = async (
  youtubeId,
  context,
) => {
  const {document} = context
  const site = document?.site

  if (!youtubeId || !document?._id || !document._type || typeof site !== 'string') {
    return true
  }

  const publishedId = document._id.replace(/^drafts\./, '')
  const draftId = `drafts.${publishedId}`
  const client = context.getClient({apiVersion})

  const isUnique = await client.fetch<boolean>(
    `!defined(*[
      _type == $type &&
      site == $site &&
      youtubeId == $youtubeId &&
      !(_id in [$draftId, $publishedId])
    ][0]._id)`,
    {
      draftId,
      publishedId,
      site,
      youtubeId,
      type: document._type,
    },
    {perspective: 'raw'},
  )

  return isUnique || 'Another sermon on this site already uses this YouTube video ID.'
}
