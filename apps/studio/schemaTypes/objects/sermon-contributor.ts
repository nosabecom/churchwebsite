import {UsersIcon} from '@sanity/icons/Users'
import {defineField, defineType} from 'sanity'
import {personOnSameSiteFilter} from '../shared/sites'

export const contributorRoles = [
  {title: 'Preacher', value: 'Preacher'},
  {title: 'Co-Preacher', value: 'Co-Preacher'},
  {title: 'Worship Lead', value: 'Worship Lead'},
  {title: 'Service Host', value: 'Service Host'},
  {title: 'Opening / Closing Prayer', value: 'Opening / Closing Prayer'},
  {title: 'Announcements', value: 'Announcements'},
  {title: 'Media / Production', value: 'Media / Production'},
  {title: 'Special Ministration', value: 'Special Ministration'},
] as const

export const sermonContributor = defineType({
  name: 'sermonContributor',
  title: 'Service contributor',
  type: 'object',
  icon: UsersIcon,
  fields: [
    defineField({
      name: 'person',
      title: 'Person',
      type: 'reference',
      to: [{type: 'person'}],
      options: {filter: personOnSameSiteFilter},
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'role',
      title: 'Role',
      type: 'string',
      options: {
        list: contributorRoles.map(({title, value}) => ({title, value})),
      },
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'timestampSeconds',
      title: 'Service timestamp (seconds)',
      description: 'Optional offset in the YouTube recording where this contributor appeared.',
      type: 'number',
      validation: (rule) => rule.integer().min(0),
    }),
    defineField({
      name: 'note',
      title: 'Note',
      type: 'string',
      validation: (rule) => rule.max(140),
    }),
  ],
  preview: {
    select: {
      honorific: 'person.honorific',
      name: 'person.name',
      role: 'role',
      media: 'person.photo',
    },
    prepare: ({honorific, name, role, media}) => {
      const fullName = [honorific, name].filter(Boolean).join(' ')
      return {
        title: fullName || 'Unassigned person',
        subtitle: role || 'Contributor',
        media,
      }
    },
  },
})
