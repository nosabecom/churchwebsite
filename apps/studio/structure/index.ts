import {CheckmarkCircleIcon} from '@sanity/icons/CheckmarkCircle'
import {EnvelopeIcon} from '@sanity/icons/Envelope'
import {FolderIcon} from '@sanity/icons/Folder'
import {HeartIcon} from '@sanity/icons/Heart'
import {HomeIcon} from '@sanity/icons/Home'
import {UserIcon} from '@sanity/icons/User'
import {UsersIcon} from '@sanity/icons/Users'
import {VideoIcon} from '@sanity/icons/Video'
import type {StructureBuilder, StructureResolver} from 'sanity/structure'
import {
  newsletterIssueTemplateId,
  sermonSeriesTemplateId,
  sermonTemplateId,
  sites,
  type Site,
} from '../schemaTypes/shared/sites'

const siteIcons = {
  churchMain: HomeIcon,
  womanExcel: HeartIcon,
} satisfies Record<Site, typeof HomeIcon>

const siteSection = (S: StructureBuilder, site: (typeof sites)[number]) => {
  const sermonItems =
    site.value === 'churchMain'
      ? [
          S.listItem()
            .id(`${site.value}-sermons-needs-review`)
            .title('Sermons — Needs review')
            .icon(CheckmarkCircleIcon)
            .child(
              S.documentList()
                .id(`${site.value}-sermons-review-queue`)
                .title(`${site.title} sermons awaiting review`)
                .schemaType('sermon')
                .filter(
                  '_type == "sermon" && site == $site && ((_id in path("drafts.**") && automation.reviewStatus != "ignored") || automation.reviewStatus == "needs_speaker")',
                )
                .params({site: site.value})
                .defaultOrdering([{field: 'publishedAt', direction: 'desc'}])
                .menuItems(S.documentTypeList('sermon').getMenuItems())
                .initialValueTemplates([S.initialValueTemplateItem(sermonTemplateId(site.value))]),
            ),
          S.listItem()
            .id(`${site.value}-sermons`)
            .title('All sermons')
            .icon(VideoIcon)
            .child(
              S.documentList()
                .id(`${site.value}-sermon-documents`)
                .title(`${site.title} sermons`)
                .schemaType('sermon')
                .filter('_type == "sermon" && site == $site')
                .params({site: site.value})
                .defaultOrdering([{field: 'publishedAt', direction: 'desc'}])
                .menuItems(S.documentTypeList('sermon').getMenuItems())
                .initialValueTemplates([S.initialValueTemplateItem(sermonTemplateId(site.value))]),
            ),
          S.listItem()
            .id(`${site.value}-sermon-series`)
            .title('Sermon series')
            .icon(FolderIcon)
            .child(
              S.documentList()
                .id(`${site.value}-sermon-series-documents`)
                .title(`${site.title} sermon series`)
                .schemaType('sermonSeries')
                .filter('_type == "sermonSeries" && site == $site')
                .params({site: site.value})
                .defaultOrdering([{field: 'title', direction: 'asc'}])
                .menuItems(S.documentTypeList('sermonSeries').getMenuItems())
                .initialValueTemplates([
                  S.initialValueTemplateItem(sermonSeriesTemplateId(site.value)),
                ]),
            ),
        ]
      : []

  return S.listItem()
    .id(site.value)
    .title(site.title)
    .icon(siteIcons[site.value])
    .child(
      S.list()
        .id(`${site.value}-content`)
        .title(site.title)
        .items([
          ...sermonItems,
          S.listItem()
            .id(`${site.value}-newsletter-issues`)
            .title('Newsletter issues')
            .icon(EnvelopeIcon)
            .child(
              S.documentList()
                .id(`${site.value}-newsletter-issue-documents`)
                .title(`${site.title} newsletter issues`)
                .schemaType('newsletterIssue')
                .filter('_type == "newsletterIssue" && site == $site')
                .params({site: site.value})
                .defaultOrdering([
                  {field: 'issue', direction: 'desc'},
                  {field: 'publishedAt', direction: 'desc'},
                ])
                .menuItems(S.documentTypeList('newsletterIssue').getMenuItems())
                .initialValueTemplates([
                  S.initialValueTemplateItem(newsletterIssueTemplateId(site.value)),
                ]),
            ),
        ]),
    )
}

const peopleDirectorySection = (S: StructureBuilder) =>
  S.listItem()
    .id('people-directory')
    .title('People & Speakers')
    .icon(UsersIcon)
    .child(
      S.list()
        .id('people-directory-views')
        .title('People & Speakers')
        .items([
          S.listItem()
            .id('people-all')
            .title('All people')
            .icon(UsersIcon)
            .child(
              S.documentTypeList('person')
                .title('All people & speakers')
                .defaultOrdering([{field: 'name', direction: 'asc'}]),
            ),
          S.listItem()
            .id('people-regular')
            .title('Pastors & regular ministers')
            .icon(UserIcon)
            .child(
              S.documentList()
                .id('people-regular-list')
                .title('Pastors & regular ministers')
                .schemaType('person')
                .filter('_type == "person" && isGuest != true')
                .defaultOrdering([{field: 'name', direction: 'asc'}]),
            ),
          S.listItem()
            .id('people-guests')
            .title('Guest speakers')
            .icon(UserIcon)
            .child(
              S.documentList()
                .id('people-guests-list')
                .title('Guest speakers')
                .schemaType('person')
                .filter('_type == "person" && isGuest == true')
                .defaultOrdering([{field: 'name', direction: 'asc'}]),
            ),
        ]),
    )

export const structure: StructureResolver = (S) =>
  S.list()
    .title('Website content')
    .items([
      ...sites.map((site) => siteSection(S, site)),
      S.divider(),
      peopleDirectorySection(S),
    ])
