import {newsletterIssue} from './documents/newsletter-issue'
import {person} from './documents/person'
import {sermon} from './documents/sermon'
import {sermonSeries} from './documents/sermon-series'
import {editorialImage} from './objects/editorial-image'
import {link} from './objects/link'
import {migrationMetadata} from './objects/migration-metadata'
import {portableText} from './objects/portable-text'
import {seo} from './objects/seo'
import {sermonAutomation} from './objects/sermon-automation'
import {sermonContributor} from './objects/sermon-contributor'
import {sermonScripture} from './objects/sermon-scripture'
import {transcriptSegment} from './objects/transcript-segment'

export const schemaTypes = [
  link,
  editorialImage,
  seo,
  portableText,
  migrationMetadata,
  sermonContributor,
  sermonScripture,
  transcriptSegment,
  sermonAutomation,
  person,
  sermonSeries,
  sermon,
  newsletterIssue,
]
