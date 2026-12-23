import {FolderIcon} from '@sanity/icons/Folder'
import {defineField, defineType} from 'sanity'
import {isSlugUniqueWithinSite} from '../shared/site-slug-is-unique'
import {siteOwnershipField, siteTitle} from '../shared/sites'

export const sermonSeries = defineType({
  name: 'sermonSeries',
  title: 'Sermon series',
  type: 'document',
  icon: FolderIcon,
  fields: [
    siteOwnershipField,
    defineField({
      name: 'title',
      title: 'Series title',
      type: 'string',
      validation: (rule) => rule.required().max(100),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      options: {
        source: 'title',
        maxLength: 96,
        isUnique: isSlugUniqueWithinSite,
      },
      validation: (rule) =>
        rule.required().custom((slug) => {
          if (!slug?.current) return true
          return (
            /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug.current) ||
            'Use lowercase letters, numbers, and single hyphens only.'
          )
        }),
    }),
    defineField({
      name: 'description',
      title: 'Description',
      type: 'text',
      rows: 3,
      validation: (rule) => rule.max(280),
    }),
    defineField({
      name: 'coverImage',
      title: 'Cover image',
      type: 'editorialImage',
    }),
    defineField({
      name: 'active',
      title: 'Active series',
      description: 'Active series are prioritized when the ingestion pipeline suggests a series.',
      type: 'boolean',
      initialValue: true,
    }),
  ],
  orderings: [
    {
      title: 'Title A–Z',
      name: 'titleAsc',
      by: [{field: 'title', direction: 'asc'}],
    },
  ],
  preview: {
    select: {
      title: 'title',
      site: 'site',
      active: 'active',
      media: 'coverImage',
    },
    prepare: ({title, site, active, media}) => ({
      title: title || 'Untitled series',
      subtitle: [siteTitle(site), active === false ? 'Archived' : 'Active'].join(' · '),
      media,
    }),
  },
})
