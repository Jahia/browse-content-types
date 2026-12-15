import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useQuery} from '@apollo/client';
import {shallowEqual, useSelector} from 'react-redux';
import {useTranslation} from 'react-i18next';
import {Button, ChevronDown, ChevronUp, Chip, DataTable, Loader, Lock, Pagination, SortIndicator, Thumbnail, Typography} from '@jahia/moonstone';
import {ContextualMenu, DisplayAction, registry} from '@jahia/ui-extender';
import {ButtonRendererNoLabel} from '@jahia/jcontent';
import {type ContentTypesRow, buildRecordQuery} from './ContentTypesRecordQuery';
import {missingTranslations, translatableProperties} from './ContentTypesTranslations';
import {isLanguageField, labelForValue, languageCodeFor} from './ContentTypesFieldTypes';
import {MIN_SEARCH_LENGTH, sanitiseTokens} from './ContentTypesSearch';
import {WIDE_COMMON_FIELDS, columnWidthFor, commonColumnWidth} from './ContentTypesColumnWidth';
import {siteRelativePath} from './ContentTypesPaths';
import {isBulkSelection} from './ContentTypesSelection';
import {ContentTypesThumbnailPreview} from './ContentTypesThumbnailPreview';
import type {ColumnField} from './useContentTypeColumns';
import type {Filter, NodeConstraint} from './filters/filters.types';
import {NAMESPACE} from '../ContentTypes.register';
import styles from './ContentTypes.module.scss';

const DEFAULT_ITEMS_PER_PAGE = 25;
const ITEMS_PER_PAGE_OPTIONS = [10, 25, 50, 100];

/** Pause after the last keystroke before searching, so a typed word is one query, not several. */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * How many records a collated sort reads before it stops claiming to have sorted all of them.
 *
 * A sort the browser performs needs the rows in the browser, so sorting a text or choicelist column
 * fetches a window instead of a page - see sortingFor for why neither of those can be ordered on
 * the server at all. Beyond this many, the table says what it actually sorted rather than quietly
 * ordering the first two thousand and presenting that as the whole set.
 */
const COLLATED_SORT_CAP = 2000;

/**
 * The Name column, which is a fixed width that scrolls rather than a cut that has to be guessed.
 *
 * Every other text column has held its content in a bounded cell and let it scroll on hover; Name was
 * the exception, cut short with an ellipsis so the only way to read a long one was the tooltip. It is
 * bounded the same way now, and the width no longer follows the data - a column that sized itself to
 * whatever the longest name happened to be is what made it too wide in the first place.
 *
 * The cut that remains is a backstop, not a display choice. A rich text record's display name is its
 * entire body, and putting a few thousand characters into every row so that they can in principle be
 * scrolled past is a cost with nothing to show for it. 300 is far past anything worth scrolling and
 * well short of an article.
 */
/*
 * The name is the column a reader looks at first and the one that identifies a row, so it is the one
 * worth spending width on. 220px was under thirty characters, and on this site an estate's name runs
 * to 59 on the median and 144 at the longest - so the column was truncating almost every row while
 * three author columns beside it sat two thirds empty.
 */
const NAME_COLUMN_WIDTH = '320px';
const MAX_NAME_LENGTH = 300;

/**
 * The name this table's refetch is registered under.
 *
 * jContent's actions end by refetching everything registered as a `refetcher`, which is how its own
 * list view comes back up to date after a publish or a delete. Joining that sweep is what makes the
 * selection bar's actions refresh these rows. The name has to be this module's own: jContent
 * registers its content list as `CONTENT_DATA`, and reusing that would replace its entry rather
 * than add to it.
 */
// Namespaced, because the refetcher registry is shared by every module on the page and a bare
// name is one collision away from another module's table being refetched instead of this one.
const REFETCHER = 'browse-content-types:table';

/**
 * How long after a menu closes the table waits before reloading.
 *
 * Clicking an entry closes the menu and starts the action at the same moment, so a reload timed to
 * the close itself can read the repository before the action has written to it. Long enough for a
 * single mutation to land, short enough that a lock appears to take effect as it is clicked.
 */
const MENU_SETTLE_MS = 600;

/**
 * The backstop on a name's length, cut on a word boundary where there is one near the end, as
 * jContent does. Only the Name column needs it, and only against a rich text record whose display
 * name is its entire body; the full text stays in the cell's title either way.
 */
const ellipsize = text => {
    if (!text || text.length <= MAX_NAME_LENGTH) {
        return text;
    }

    const cut = text.slice(0, MAX_NAME_LENGTH);
    const lastSpace = cut.lastIndexOf(' ');
    return `${(lastSpace > MAX_NAME_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
};

/**
 * Publication status to the chip that shows it.
 *
 * Only the three states asked for are named. Anything else - unpublished, marked for deletion,
 * a conflict - keeps its own status text in a neutral chip rather than being folded into one of
 * the three, which would state something untrue about the record.
 */
const PUBLICATION_CHIPS = {
    PUBLISHED: {labelKey: 'label.publication.published', color: 'success'},
    MODIFIED: {labelKey: 'label.publication.modified', color: 'warning'},
    // Withdrawn from live after having been published, which is not the same as never having been -
    // and worth telling apart at a glance, since only one of the two is a state somebody chose.
    UNPUBLISHED: {labelKey: 'label.publication.unpublished', color: 'danger'},
    NOT_PUBLISHED: {labelKey: 'label.publication.notPublished', color: 'default'}
};

const humanise = status => status.toLowerCase().replace(/_/g, ' ');

type ColumnSortControlProps = {
    label: string;
    isSorted?: boolean;
    direction?: 'ascending' | 'descending';
    onToggle: () => void;
};

/**
 * A column's sort control: the arrow in its header, and only the arrow.
 *
 * Moonstone sorts from the whole header cell, which made the whole heading a sort control.
 * Confining that to the arrow with `pointer-events` did not work either: the rule matched
 * `[class*='sort']`, and the indicator's base class is `moonstone-SortIndicator`, so only `-sorted`
 * ever matched. The arrow of a column that was not already sorted took no clicks at all, which left
 * no way to sort by a different column.
 *
 * So the sort is ours: the column carries no `isSortable`, the table is given no `onSortChange`, and
 * this button is the only thing that reorders anything. Two buttons, two meanings, and the arrow is
 * reachable from the keyboard - which a sort living on a non-focusable `th` never was.
 */
const ColumnSortControl = ({label, isSorted, direction, onToggle}: ColumnSortControlProps) => {
    const classes = [styles.headerSort];
    if (!isSorted) {
        classes.push(styles.headerSortInactive);
    }

    return (
        <Button
            variant="ghost"
            size="small"
            icon={<SortIndicator isSorted={isSorted} direction={direction}/>}
            aria-label={label}
            title={label}
            className={classes.join(' ')}
            data-sel-role={isSorted ? 'column-sort-active' : 'column-sort'}
            onClick={onToggle}
        />
    );
};


/**
 * The day in the cell, the moment in the tooltip.
 *
 * A column is scanned, so the cell carries only what tells one row from another - and the time of day
 * cost width in every row to separate two things changed the same afternoon. Which is exactly when
 * the time does matter, so it is a hover away rather than gone: the tooltip spells the date out in
 * full, down to the minute.
 *
 * The `key` is taken as an argument rather than set at the call site because several dates can share
 * a cell, and a key written into JSX from a loop index is what the linter objects to.
 */
const renderDate = (value, {dateFormat, dateTimeFormat}, key) => {
    if (!value) {
        return '-';
    }

    const date = new Date(value);
    return <span key={key} title={dateTimeFormat.format(date)}>{dateFormat.format(date)}</span>;
};

/** A list of values as one cell, or a dash where there are none to show. */
const joinOrDash = values => (values?.length > 0 ? values.filter(Boolean).join(', ') || '-' : '-');

/**
 * A boolean as a coloured token rather than a word, so that a column of them is read by colour
 * instead of one cell at a time. The same kind of chip the publication column uses, so the two read
 * as the same sort of thing rather than as two inventions.
 *
 * Anything that is not the string "true" is false, which is what a boolean property means: it holds
 * one or the other. A property never set at all does not reach here - it shows the dash every unset
 * field shows, rather than being reported as false, which would state something the repository does
 * not actually say.
 */
const renderBoolean = (value, t, key) => {
    const isTrue = value === 'true';
    return (
        <Chip
            key={key}
            color={isTrue ? 'success' : 'danger'}
            label={isTrue ? t('label.boolean.true') : t('label.boolean.false')}
            data-sel-boolean={isTrue}
        />
    );
};

type ChipListProps = {
    /** The labels to draw, in the order they should read. Deduplicated here. */
    values?: string[];

    /** Which kind of thing the chips hold, for the selector each one carries. */
    selectorAttribute?: string;

    /** Given a drawn label, the tooltip it should carry - or nothing for no tooltip. */
    titleFor?: (label: string) => string | undefined;

    /** How many to draw before the rest go behind the arrow. Omitted means all of them, no arrow. */
    limit?: number;
};

/**
 * A list of labels as one chip each, the way Content Editor draws a tag field.
 *
 * Content Editor gives every tag its own chip - a `Chip` per value in its MultipleInput, muted while
 * read only. The chip here is Moonstone's rather than the `@jahia/design-system-kit` one that field
 * still uses, since Moonstone is what this table already draws publication states and booleans with,
 * but it is the same idea: a tag is a thing in its own right, and a row of them reads as a set at a
 * glance where a joined string reads as a sentence.
 *
 * Neutral on purpose. Green, amber and red carry meaning in this table - a publication state, a
 * boolean - and a tag is not a status, so colouring one would say something that is not true.
 *
 * It also settles what the joined form could not: a tag containing a comma was indistinguishable
 * from two tags.
 */
const ChipList = ({values, selectorAttribute = 'data-sel-tag', titleFor, limit}: ChipListProps) => {
    const {t} = useTranslation(NAMESPACE);
    const [isExpanded, setIsExpanded] = useState(false);

    // Deduplicated, which a set of labels should be anyway, and which lets the label itself be the
    // key rather than a position that changes meaning as the list does.
    const items = [...new Set((values || []).filter(Boolean))];
    if (items.length === 0) {
        return '-';
    }

    // Capped where a caller asks for it - see MAX_CELL_ITEMS. Counted AFTER deduplicating, so a
    // value stored twice does not spend one of the places and then turn up again behind the arrow
    // as though it were something else.
    const shown = (limit && !isExpanded) ? items.slice(0, limit) : items;
    const hidden = items.length - shown.length;
    const canExpand = hidden > 0 || isExpanded;

    return (
        <span className={isExpanded ? styles.chipListExpanded : styles.chipList}>
            {shown.map(value => (
                // The attribute names what KIND of thing the chip holds, which a test selecting one
                // needs and a reader of the markup does too. Parameters rather than a second copy
                // of this function: a language badge and a tag are drawn identically on purpose,
                // and two functions would be free to stop being.
                //
                // `title` reaches the DOM because Moonstone's Chip takes every div prop - which is
                // the same reason the selector attribute arrives. A chip with nothing more to say
                // than its own label passes none, rather than a tooltip repeating what is read.
                <Chip
                    key={value}
                    color="default"
                    label={value}
                    title={titleFor?.(value)}
                    {...{[selectorAttribute]: value}}
                />
            ))}
            {canExpand && (
                /*
                 * The rest, a click away rather than counted and left there.
                 *
                 * A button and not a bare icon: it is the one thing in a row that can be clicked
                 * for its own sake, so it has to be reachable by keyboard and has to say what it
                 * does. `stopPropagation` because the row underneath responds to clicks of its own,
                 * and opening a record is not what somebody asking to see two more tags meant.
                 *
                 * The row grows to fit when it opens - a table row treats its height as a minimum,
                 * so the cell's content decides, which is the same property the image previews
                 * rely on.
                 */
                <button
                    type="button"
                    className={styles.chipListToggle}
                    aria-expanded={isExpanded}
                    title={isExpanded ? t('label.chips.less') : t('label.chips.more', {count: hidden})}
                    aria-label={isExpanded ? t('label.chips.less') : t('label.chips.more', {count: hidden})}
                    data-sel-role="chip-list-toggle"
                    onClick={event => {
                        event.stopPropagation();
                        setIsExpanded(current => !current);
                    }}
                >
                    {isExpanded ? <ChevronUp/> : <ChevronDown/>}
                </button>
            )}
        </span>
    );
};


/** A list of labels as one chip each, for a caller with no element of its own to render. */
const renderChipList = (values, options = {}) => <ChipList values={values} {...options}/>;

/**
 * A language column: one badge per language, holding the code rather than its name.
 *
 * Drawn like a tag because it is the same kind of thing - a short label belonging to a set, where
 * what a reader does is scan for one rather than read the line. Neutral for the same reason: a
 * language is not a status.
 *
 * The codes come from `languageCodeFor`, which falls back to the label where the stored value is not
 * a code - so a badge never shows something nobody can read, it just occasionally shows a longer
 * word. Deduplicated by `renderChipList`, which also matters more here than for tags: `en` and `EN`
 * stored on the same record are one language and would otherwise be two badges.
 *
 * **The name the code stands for is kept, as the badge's tooltip.** Trading "English" for EN is a
 * trade only while the reader knows the codes, and two-letter codes are not equally guessable in
 * every language - so what was given up is a hover away rather than gone. A code that IS its own
 * label - the fallback above, and a definition offering no labels at all - gets no tooltip, since
 * repeating the badge in a tooltip tells a reader nothing.
 */
const renderLanguageChips = (field, values) => {
    const names = new Map();
    const codes = (values || []).map(value => {
        const code = languageCodeFor(field, value);
        const name = labelForValue(field, value);
        // Against the stored VALUE rather than against the code: a definition offering no labels at
        // all answers with the value itself, so `en` would differ from `EN` and earn a tooltip
        // saying "en" - the badge again, in lower case. A real label is one that is not the value.
        if (name && name !== value) {
            names.set(code, name);
        }

        return code;
    });

    return renderChipList(codes, {
        selectorAttribute: 'data-sel-language',
        titleFor: code => names.get(code)
    });
};

/**
 * Whether a record is locked, and by whom.
 *
 * Two fields answer two different questions, and both matter. `details` is the list of locks a node
 * carries - who holds each and of what kind - and is empty when there are none.
 * `lockedAndCannotBeEdited` is whether a lock actually stands in the way of editing, which it does
 * not when the lock is the reader's own. So a record locked by someone else reads as a warning, and
 * one an editor holds themselves reads as a plain statement of fact.
 *
 * The owner names carry the tooltip rather than the label, since a lock type ("engine",
 * "validation") explains a lock an editor cannot simply take back.
 */
const renderLock = (data, t) => {
    const details = data.lockInfo?.details || [];
    if (details.length === 0 && !data.lockedAndCannotBeEdited) {
        return '-';
    }

    // One lock per language is normal, so the same person appears more than once.
    const owners = [...new Set(details.map(detail => detail.owner).filter(Boolean))];
    const types = [...new Set(details.map(detail => detail.type).filter(Boolean))];
    const blocked = Boolean(data.lockedAndCannotBeEdited);

    return (
        <span title={types.length > 0 ? types.join(', ') : undefined}>
            <Chip
                icon={<Lock/>}
                color={blocked ? 'warning' : 'default'}
                label={owners.length > 0 ? owners.join(', ') : t('label.lock.locked')}
                data-sel-lock={blocked ? 'blocked' : 'locked'}
            />
        </span>
    );
};

/**
 * How each field common to every node reads its value off the row, keyed by the same field.key
 * used everywhere else - the picker, the hook's catalog, and ContentTypesRecordQuery's aliases.
 * A few (path, systemName, id) were already being fetched for other reasons, so they need no
 * property alias of their own; the rest read the alias ContentTypesRecordQuery adds for them.
 */
const COMMON_RENDERERS = {
    type: data => data.primaryNodeType?.displayName || data.primaryNodeType?.name || '-',
    createdBy: data => data.createdBy?.value || '-',
    createdDate: (data, context) => renderDate(data.createdDate?.value, context),
    lastModified: (data, context) => renderDate(data.lastModified?.value, context),
    lastModifiedBy: data => data.lastModifiedBy?.value || '-',
    publicationStatus: (data, {t}) => {
        const status = data.aggregatedPublicationInfo?.publicationStatus;
        if (!status) {
            return null;
        }

        const chip = PUBLICATION_CHIPS[status];
        return (
            <Chip color={chip ? chip.color : 'default'}
                  label={chip ? t(chip.labelKey) : humanise(status)}
                  data-sel-publication-status={status}
            />
        );
    },
    /*
     * The languages this record is behind in, one badge each, with what each is missing in its
     * tooltip.
     *
     * A badge per language rather than one run-on string: a record short in two languages is two
     * separate pieces of work, and reading "fr: Title, Subtitle de: Body" as one line invites
     * mis-parsing it. The names themselves are a hover away rather than written out, because the
     * question this column is scanned for is which languages are behind - the list of fields is
     * read only once somebody has decided to act on one of them, and printing it cost the column's
     * whole width and a taller row for every record with a gap.
     *
     * A complete record shows nothing at all - not a dash - because a dash reads as "no value here"
     * where the truth is "nothing missing", which is the opposite.
     */
    missingTranslations: (data, {languages, translatableFields}) => {
        const gaps = missingTranslations(data, languages, translatableFields);
        if (gaps.length === 0) {
            return null;
        }

        return (
            <span className={styles.missingTranslations} data-sel-missing-languages={gaps.length}>
                {gaps.map(gap => (
                    // The badge alone, with what is missing in its tooltip. The names used to be
                    // written out beside it, which is the whole column's width spent on a list that
                    // is only read when somebody has already decided to act on that language - and
                    // on a record short in two languages it was two lines of it, pushing every row
                    // taller. What the column is scanned for is WHICH languages are behind.
                    <Chip
                        key={gap.language}
                        color="warning"
                        label={gap.language}
                        title={gap.properties.join(', ')}
                        data-sel-missing-language={gap.language}
                    />
                ))}
            </span>
        );
    },
    publishedOn: (data, context) => renderDate(data.publishedOn?.value, context),
    publishedBy: data => data.publishedBy?.value || '-',
    // Joined the same way a multi-valued content type field is, so a list reads the same wherever it
    // came from. A node without the mixin has no property at all and shows the same dash as one that
    // has it and was left empty - the distinction is not one an editor of this table can act on.
    // Three, then an arrow for the rest - the same cap the image previews use, from the same
    // constant. A row of tags is scanned, not read, and a record carrying a dozen of them was
    // setting the width of the column for every record that carries two. The difference from the
    // images is that these can be shown in place: a tag is a word, so the rest fit in the row once
    // somebody asks for them, where three more thumbnails would not.
    tags: data => renderChipList(data.tags?.values, {limit: MAX_CELL_ITEMS}),
    categories: data => joinOrDash(data.categories?.refNodes?.map(node => node.displayName)),
    lock: (data, {t}) => renderLock(data, t),
    // Shortened to where it sits inside the site, since every row in this table is in that site by
    // construction - the prefix would say the same thing on every row while costing the column the
    // width the distinguishing tail needs. The whole path stays in the tooltip, so nothing is lost
    // to anyone who wants to copy it.
    path: (data, {site}) => <span title={data.path}>{siteRelativePath(data.path, site)}</span>,
    systemName: data => data.name,
    id: data => data.uuid
};

/**
 * How many items a cell draws before it stops and counts the rest.
 *
 * Shared by the image previews and the tag chips rather than one number each, so a cell holding
 * three of something always looks like a cell holding three of something. Both overflow the same
 * way too - a muted `+N` after the last one drawn - which is what makes the count read as "there is
 * more here" rather than as part of the content.
 */
const MAX_CELL_ITEMS = 3;

/**
 * A value a browser can be sent to, or null.
 *
 * Decided on the value, not on the property's declared type. JCR has a URI type, but no definition
 * Jahia ships uses it - a link's address is a plain string, `j:url` on jnt:externalLink included -
 * so keying off the type would recognise nothing on a real site.
 *
 * The two schemes are an allowlist rather than a blocklist, and that is the point: content is
 * written by people, and a `javascript:` or `data:` value turned into an anchor by a table would be
 * a way of getting a script to run from something someone typed into a field.
 */
const LINK_VALUE = /^(?:https?:\/\/|mailto:)\S+$/i;

const linkHref = value => (typeof value === 'string' && LINK_VALUE.test(value) ? value : null);

/**
 * One address as an anchor.
 *
 * Opens in a new tab with `rel="noopener noreferrer"`, which is what jContent uses on the anchors it
 * has. The click is stopped from travelling any further because a click anywhere on a row toggles
 * that row's checkbox - following a link would otherwise select the row on the way out.
 */
const renderLink = (href, text) => (
    <a
        className={styles.link}
        href={href}
        title={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={event => event.stopPropagation()}
    >
        {text}
    </a>
);

/**
 * A list where each entry is an anchor if it has an address and plain text if it does not, so a
 * field holding a mix of the two still reads as one list rather than two.
 */
const renderLinkList = items => (
    <span className={styles.linkList}>
        {items.map((item, index) => (
            <React.Fragment key={item.key}>
                {index > 0 && ', '}
                {item.href ? renderLink(item.href, item.text) : item.text}
            </React.Fragment>
        ))}
    </span>
);

/**
 * What to draw for a referenced node, and which element draws it - or null where there is nothing.
 *
 * Built here rather than taken from the server. `thumbnailUrl` answers with a bare `?t=thumbnail`,
 * which a browser is entitled to keep serving from its cache after the image behind it changes -
 * so re-cropping a picture would leave the old one on screen. Stamping the node's own last-modified
 * date into the address is how jContent's media grid and its preview both avoid that, and it costs
 * nothing here because the date arrives with the reference.
 *
 * **Three cases, and two of them have no rendition to ask for.** Jahia's image service generates
 * none for WebP and none for video, so for both the original file stands in as its own preview.
 * They differ in what can draw them: an `<img>` renders the WebP, and a `<video>` is needed for the
 * video - pointing an `<img>` at a `.webm` draws a broken image, which is worse than the file name
 * it replaced.
 *
 * Video was falling through all of this until now. An animated portrait on a real site is a WebM,
 * so it had no thumbnail, was not WebP, is not a link, and ended up drawn as its file name in plain
 * text - which is the one thing a picture column is not for.
 */
const previewFor = node => {
    if (!node?.path) {
        return null;
    }

    const mimeType = node.content?.mimeType?.value || '';
    const isWebp = mimeType === 'image/webp';
    const isVideo = mimeType.startsWith('video/');

    if (!node.hasThumbnail && !isWebp && !isVideo) {
        return null;
    }

    // Every character escaped except the separators, so a file whose name has a space or an accent
    // in it still resolves. Same expression jContent builds its own file URLs with, plus the `u`
    // flag: without it an astral character - an emoji in a file name - is matched as two lone
    // surrogates, and `encodeURIComponent` throws URIError on a lone surrogate. That throw escapes
    // a cell renderer and takes the whole listing down, so the flag is what keeps one oddly named
    // file from being a dead screen for everyone.
    const path = node.path.replace(/[^/]/gu, encodeURIComponent);
    const contextPath = window.contextJsParameters?.contextPath || '';
    const stamp = node.lastModified?.value ? `lastModified=${encodeURIComponent(node.lastModified.value)}` : '';
    // Neither WebP nor video has a rendition to ask for - see above.
    const query = [stamp, (isWebp || isVideo) ? '' : 't=thumbnail'].filter(Boolean).join('&');
    const url = `${contextPath}/files/default${path}${query ? `?${query}` : ''}`;

    // The same file at the size the hover preview draws it. `thumbnail2` is Jahia's own larger
    // rendition - the one jContent's media grid uses - and asking for it by name costs nothing
    // here because the address is built from parts already in hand. Where there is no rendition to
    // ask for, the original file is already what the cell points at, so the two addresses agree.
    const largeQuery = [stamp, (isWebp || isVideo) ? '' : 't=thumbnail2'].filter(Boolean).join('&');
    const largeUrl = `${contextPath}/files/default${path}${largeQuery ? `?${largeQuery}` : ''}`;

    // A media fragment naming the very start of the video, which is what gets a frame on screen
    // rather than an empty black box before anybody hovers. `preload="metadata"` is enough for that
    // in Chrome and Firefox; Safari wants to be told which moment to show.
    return {kind: isVideo ? 'video' : 'image', url: isVideo ? `${url}#t=0.001` : url, largeUrl};
};

/**
 * Referenced nodes drawn as what they point at.
 *
 * Only used when at least one of them has a preview: a reference to ordinary content has none, and a
 * row of grey placeholders would say less than the names do. One that has no preview of its own
 * still keeps its place, so the count stays honest, and Moonstone draws it as its own grey fallback.
 *
 * A single reference gets its name beside the image - that is the usual case, one picture on a piece
 * of content, and there is room for it. Several would not fit, so those rely on the tooltip.
 */
/**
 * The images themselves, and nothing written out beside them.
 *
 * A lone image used to be named after its thumbnail, which cost the width of a filename in a column
 * that exists to be glanced at - and the name is already on the thumbnail as its tooltip, where it
 * is a hover away rather than permanently in the way. Every thumbnail carries it, so a cell holding
 * several is no less identifiable than a cell holding one.
 *
 * `alt` carries it too, which is what a reader who cannot see the image gets.
 */
type ReferenceThumbProps = {
    node: Record<string, any>;
    preview?: {kind?: string; url?: string; largeUrl?: string};
};

/**
 * One thumbnail in a cell, and the larger preview it offers while the pointer is over it.
 *
 * A component rather than more JSX inside `renderPreviews`, because where the pointer is has to be
 * remembered and `renderPreviews` is a plain function called from a cell renderer - there is no
 * instance there to hold state on.
 *
 * **Only a picture gets the floating preview.** A video already answers a hover by playing itself
 * where it sits, which is the better second look at a moving image and the one the cell is built
 * around; a second copy floating beside it would be two things happening on one gesture.
 */
const ReferenceThumb = ({node, preview}: ReferenceThumbProps) => {
    const [previewAt, setPreviewAt] = useState(null);
    const isVideo = preview?.kind === 'video';
    const canPreview = Boolean(!isVideo && preview?.largeUrl);

    return (
        <span
            className={styles.referenceThumb}
            title={node.displayName}
            onMouseMove={canPreview ? (event => setPreviewAt({x: event.clientX, y: event.clientY})) : undefined}
            onMouseLeave={canPreview ? (() => setPreviewAt(null)) : undefined}
        >
            {isVideo ? (
                /*
                 * The video itself, showing its first frame and playing while hovered.
                 *
                 * An animated portrait is a thing to see moving, and a still frame of one
                 * says little - but twenty-five of them playing at once in a table is a
                 * page nobody can read and a decoder doing work nobody asked for. Hovering
                 * is the gesture that already means "this row, this cell" everywhere else
                 * here, and it is what the tooltip answers to.
                 *
                 * `muted` is what lets it play at all: a browser refuses to start audio
                 * nobody asked for, and a hover is not the gesture that would permit it.
                 * `play()` is a promise and rejects where the policy still says no, so the
                 * rejection is swallowed - a preview that will not start is the still frame,
                 * which is what was there anyway.
                 */
                <video
                    muted
                    loop
                    playsInline
                    className={styles.referenceVideo}
                    src={preview.url}
                    preload="metadata"
                    aria-label={node.displayName}
                    onMouseEnter={event => {
                        const played = event.currentTarget.play();
                        if (played) {
                            played.catch(() => {});
                        }
                    }}
                    onMouseLeave={event => {
                        event.currentTarget.pause();
                        event.currentTarget.currentTime = 0;
                    }}
                />
            ) : (
                <Thumbnail
                    size="small"
                    variant="preview"
                    src={preview?.url || undefined}
                    alt={node.displayName}
                    imgProps={{loading: 'lazy'}}
                />
            )}
            {canPreview && (
                <ContentTypesThumbnailPreview src={preview.largeUrl} alt={node.displayName} at={previewAt}/>
            )}
        </span>
    );
};


const renderPreviews = previews => {
    const shown = previews.slice(0, MAX_CELL_ITEMS);
    const hidden = previews.length - shown.length;

    return (
        <span className={styles.referenceCell}>
            {shown.map(({node, preview}) => (
                <ReferenceThumb key={node.uuid || node.path} node={node} preview={preview}/>
            ))}
            {hidden > 0 && <span className={styles.referenceMore}>{`+${hidden}`}</span>}
        </span>
    );
};

/**
 * The values of a multi-valued property, each kind drawn the way its single-valued twin is.
 *
 * Its own function because every one of these kinds has to be checked again here: a multi-valued
 * property never reaches the single value cases in `renderDynamicField`, so without this a
 * multi-valued boolean or date would be the one of its kind in the table still shown as the raw
 * string it is stored as.
 *
 * Lifted out of `renderDynamicField` when the language badges pushed that function past the
 * complexity the lint allows. The split is where the data changes shape - one payload against a
 * list of plain values - rather than at whatever line happened to bring the count down.
 */
const renderMultipleValues = (field, payloadValues, context) => {
    const {t} = context;
    const values = payloadValues || [];
    if (values.length === 0) {
        return '-';
    }

    if (isLanguageField(field)) {
        return renderLanguageChips(field, values);
    }

    if (field.requiredType === 'BOOLEAN') {
        return (
            <span className={styles.chipList}>
                {values.map((value, index) => renderBoolean(value, t, index))}
            </span>
        );
    }

    if (field.requiredType === 'DATE') {
        // Each date is its own element now, carrying its own tooltip, so they cannot be joined
        // into one string. The commas between them come from a rule instead - see .dateList,
        // which also explains why they are not written into the text.
        return (
            <span className={styles.dateList}>
                {values.filter(Boolean).map((value, index) => renderDate(value, context, index))}
            </span>
        );
    }

    // The same treatment a single value gets, so a field holding several addresses is no less
    // usable than one holding a single address.
    return renderLinkList(values.map((value, index) => ({
        key: index,
        href: linkHref(value),
        text: labelForValue(field, value)
    })));
};

/**
 * How a content type's own field reads its value off the row, in the order the cases are tried.
 *
 * A reference resolves through `refNode`/`refNodes` to what it points at rather than showing a raw
 * uuid: as a thumbnail where that is an image, as a link where it is a link, and as a display name
 * otherwise. A value that is itself an address becomes a link too, a boolean becomes a coloured
 * chip, and a date is read the same way the created and modified dates are. Failing all of that, a
 * multi-valued property joins its values and everything else falls back to the plain value string.
 *
 * Only external links are addresses here. An internal one - jnt:nodeLink, or the jmix:internalLink
 * mixin - holds a reference rather than a URL, and turning that into something to open means asking
 * its target for a `renderUrl` and being ready for null, since such a link is allowed to point at a
 * folder that has no page of its own. Those keep showing their title as text.
 */
const renderDynamicField = (field, payload, context) => {
    const {t} = context;
    if (!payload) {
        return '-';
    }

    const referenced = field.multiple ? payload.refNodes : (payload.refNode && [payload.refNode]);
    const previews = (referenced || []).map(node => ({node, preview: previewFor(node)}));

    if (previews.some(entry => entry.preview)) {
        return renderPreviews(previews);
    }

    // A reference to a link reads as the link itself: the title an editor gave it, pointing where it
    // points, with the address in the tooltip since a title says nothing about where it leads.
    if (previews.some(({node}) => linkHref(node.linkUrl?.value))) {
        return renderLinkList(previews.map(({node}) => {
            const href = linkHref(node.linkUrl?.value);
            return {
                key: node.uuid || node.path,
                href,
                text: node.displayName || href || '-'
            };
        }));
    }

    if (field.multiple) {
        if (previews.length > 0) {
            return renderLinkList(previews.map(({node}) => ({
                key: node.uuid || node.path,
                text: node.displayName
            })));
        }

        return renderMultipleValues(field, payload.values, context);
    }

    if (payload.refNode) {
        return payload.refNode.displayName || '-';
    }

    if (payload.value === null || payload.value === undefined) {
        return '-';
    }

    if (field.requiredType === 'BOOLEAN') {
        return renderBoolean(payload.value, t);
    }

    // Read the same way as the created and modified dates above. Without this a content type's own
    // date field was the one date in the table left as the timestamp the repository stores it as,
    // hour, seconds, timezone offset and all.
    if (field.requiredType === 'DATE') {
        return renderDate(payload.value, context);
    }

    // One language is drawn as a badge too, so a `forceLanguage` column and a `languages` column read
    // as the same kind of thing rather than one being prose and the other a set.
    if (isLanguageField(field)) {
        return renderLanguageChips(field, [payload.value]);
    }

    // A property holding an address becomes one, which is what makes browsing a link type - where
    // the address is the content - useful rather than something to copy out by hand. The whole
    // address is shown, since the cell scrolls on hover and it also carries the tooltip; a URL cut
    // short is one nobody can read or copy.
    const href = linkHref(payload.value);
    if (href) {
        return renderLink(href, href);
    }

    return labelForValue(field, payload.value);
};

const toRow = node => ({...node, displayName: node.displayName || node.name});

/**
 * Whether a record is on its way out, which the Name column draws struck through.
 *
 * Marked for deletion is not deleted: the record stays, and stays listed, until the deletion is
 * published or undone. Striking the name is how jContent's own content list says so - see its
 * CellName - and a reader moving between the two lists should not have to learn two conventions
 * for the same state.
 *
 * Mirrored rather than imported. jContent does publish this as `jcontentUtils.isMarkedForDeletion`,
 * but the record query already selects `mixinTypes` for the row menu, so the test is this one line
 * against data in hand - and the module stays able to run against a jContent whose exports it has
 * not checked, which is the bargain the rest of this screen already takes. `hasMixin` is the name
 * the same test has over there.
 */
const isMarkedForDeletion = node => (node?.mixinTypes || []).some(mixin => mixin?.name === 'jmix:markedForDeletion');

/**
 * Each word matched two ways at once, as `(word OR word*)`.
 *
 * The index stores analysed, stemmed words, so a bare term matches whole words and their
 * variants: "visits" finds "visit". A wildcard term skips the analyser and matches the raw
 * indexed form, so it finds prefixes but loses stemming: "visits*" finds nothing, while "visi*"
 * finds "visit". Neither alone is enough, and asking for both is why typing part of a word works
 * without breaking the whole words that already did.
 */
const toFullTextExpression = tokens => tokens.map(token => `(${token} OR ${token}*)`).join(' ');

/**
 * Holds back the term until typing pauses and it is long enough to be worth a query, then turns
 * it into the two forms the query needs. `isSearching` false is what sends the table back to the
 * full listing, so a term that is only punctuation searches for nothing rather than erroring.
 */
const useSearchTerm = search => {
    const [debounced, setDebounced] = useState('');

    useEffect(() => {
        const timer = setTimeout(() => setDebounced(search.trim()), SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [search]);

    return useMemo(() => {
        const tokens = sanitiseTokens(debounced);
        const cleaned = tokens.join(' ');

        if (cleaned.length < MIN_SEARCH_LENGTH) {
            return {isSearching: false, terms: '', nameTerms: '', typed: ''};
        }

        return {
            isSearching: true,
            terms: toFullTextExpression(tokens),
            // The node name arm is a LIKE, not a full text match, so it takes the plain words.
            nameTerms: `%${cleaned.toLowerCase()}%`,
            typed: cleaned
        };
    }, [debounced]);
};

/** Why the table is empty: the search, the filters, or a type with no content on the site. */
const emptyMessage = (t, {isSearching, typed, isFiltered}) => {
    if (isFiltered) {
        return t('label.noFilterResults');
    }

    return isSearching ? t('label.noSearchResults', {terms: typed}) : t('label.noContent');
};

// The defaults of the props, made once, so that a hook that depends on a prop sees no change.
const NONE: never[] = [];
const SEARCH_ONLY = (searchConstraint: NodeConstraint | null) => searchConstraint;
const NO_ROW_CLICK = () => {};

type ContentTypesTableProps = {
    /** The path of the row the side panel is currently showing, or nothing when it is closed. */
    previewedPath?: string;

    /** Given the row that was clicked, which is what the side panel is opened on. */
    onRowClick?: (row: ContentTypesRow) => void;

    contentType: string;
    search?: string;
    visibleFields?: ColumnField[];
    /** Every translatable property of the type, for the missing-translations column. Inherited ones
     *  included, which is why it comes from the type definition rather than from the columns. */
    translatableFields?: ReturnType<typeof translatableProperties>;
    /** The site's languages active in edit, which the column compares. */
    languages?: string[];
    /** The type's text properties, each given a substring arm so a search matches inside a word. */
    searchableTextProperties?: string[];
    /** The filters of the list, and the function that turns them and a search constraint into one constraint. */
    filters?: Filter[];
    toNodeConstraint?: (searchConstraint: NodeConstraint | null) => NodeConstraint | null;
    /** The ticked rows, held above so the toolbar can act on them. Whole rows rather than paths,
     *  because the bar names them and reads their node type flags. */
    selection: ContentTypesRow[];
    onSelectionChange: (rows: ContentTypesRow[]) => void;
};

export const ContentTypesTable = ({
    contentType,
    search = '',
    visibleFields = NONE,
    translatableFields = NONE,
    searchableTextProperties = NONE,
    languages = NONE,
    selection,
    filters = NONE,
    toNodeConstraint = SEARCH_ONLY,
    previewedPath,
    onSelectionChange,
    // Called on every row click, so it has a default rather than a guard at the call site.
    onRowClick = NO_ROW_CLICK
}: ContentTypesTableProps) => {
    const {t} = useTranslation(NAMESPACE);
    const {site, language, uilang} = useSelector(state => ({
        site: state.site,
        language: state.language,
        uilang: state.uilang
    }), shallowEqual);

    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState(DEFAULT_ITEMS_PER_PAGE);
    const [sortBy, setSortBy] = useState('displayName');
    const [sortDirection, setSortDirection] = useState<'ascending' | 'descending'>('ascending');

    // Sorting is driven from the header's arrow rather than from the table - see ColumnSortControl.
    // A different column starts ascending; the same column reverses. Either way the paging goes back
    // to the first page, since page 4 of one ordering says nothing about page 4 of another.
    const toggleSort = useCallback(key => {
        if (key === sortBy) {
            setSortDirection(direction => (direction === 'ascending' ? 'descending' : 'ascending'));
        } else {
            setSortBy(key);
            setSortDirection('ascending');
        }

        setCurrentPage(1);
    }, [sortBy]);

    const {isSearching, terms, nameTerms, typed} = useSearchTerm(search);
    // The filters change the result set as the search does: back to page 1, and the selection is cleared
    const filtersKey = JSON.stringify(filters);

    // Page numbers do not carry across types, and no more across a change of search: page 4 of one
    // result set is very likely past the end of the next, which would show an empty table for a
    // type that has content.
    useEffect(() => {
        setCurrentPage(1);
    }, [contentType, terms, filtersKey]);

    // The selection only ever holds rows that are on screen.
    //
    // The bar reads the selected rows themselves to decide which publish action applies, so a row
    // belonging to a page that is no longer fetched would be offered up with nothing left to check
    // it against - and a selection that survives out of sight is one an editor cannot see to
    // undo. jContent clears its own selection on each of these same events, from its reducer.
    //
    // The list is every variable the row query is issued with: whatever changes the result set has
    // to invalidate the selection taken from the previous one. `site` earns its place even though
    // switching site also changes the type, and so would clear this anyway - it does so through
    // jContent resetting its own path, which is a thing happening elsewhere rather than a guarantee
    // this table is entitled to.
    useEffect(() => {
        onSelectionChange([]);
    }, [site, contentType, terms, filtersKey, currentPage, itemsPerPage, sortBy, sortDirection, onSelectionChange]);

    // Reset the sort whenever the chosen column disappears - hiding a column that the table was
    // sorted by would otherwise keep silently requesting a sort the picker no longer offers.
    //
    // Back to the first page with it, for the reason toggleSort gives: this is a change of ordering
    // like any other, so the page number means nothing across it. Without this, unticking the sorted
    // column drops the reader into an arbitrary slice of a different ordering with nothing on screen
    // saying more than a column was removed.
    useEffect(() => {
        if (sortBy !== 'displayName' && !visibleFields.some(field => field.key === sortBy)) {
            setSortBy('displayName');
            setSortDirection('ascending');
            setCurrentPage(1);
        }
    }, [visibleFields, sortBy]);

    /** The type's own columns that are on screen, which are the ones the query has to ask for. */
    const dynamicFields = useMemo(
        () => visibleFields.filter(field => field.isDynamic),
        [visibleFields]
    );

    // Rebuilt only when the set of content-type-specific columns actually shown changes - not on
    // every render, and not when a common field becomes visible, since those are always fetched.
    //
    // The key carries the three things `dynamicFieldSelection` reads, not just the name. Cardinality
    // decides `value` against `values` and the required type decides whether a reference block is
    // emitted at all - so two types that declare the same property differently (a double on one, a
    // multi-valued string on the other) would otherwise share a key, leave the document unrebuilt,
    // and have every cell of that column read as empty for the rest of the session.
    const dynamicFieldsKey = dynamicFields
        .map(field => `${field.key}:${field.requiredType}:${field.multiple}`)
        .join(',');
    // Joined for the same reason: the language list is a fresh array out of a query result, and the
    // document only changes when the set of languages does.
    const languagesKey = languages.join(',');
    // Joined for the same reason as the others: a fresh array of the same names must not rebuild
    // the constraint on every render.
    const searchablePropertiesKey = searchableTextProperties.join(',');
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const recordQuery = useMemo(() => buildRecordQuery(dynamicFields, languages), [dynamicFieldsKey, languagesKey]);

    /**
     * The sort, as one of the two things the query can be asked for - never both.
     *
     * `ordering` is the repository's own sort on a named property, so it compares a number as a
     * number and a date as a date. Every plain value goes through it, which is what makes a numeric
     * column sortable: `fieldSorter` compares the text a field returned, and put prices in the order
     * 1, 11, 12, 2.
     *
     * `fieldSorter` is still what serves the three things that are not a plain property of the
     * record: the Name column, whose displayName is computed; a reference, which has to be ordered
     * by the name of what it points at rather than by the uuid it stores; and an internationalized
     * property, whose value sits on a translation subnode that `ordering` cannot reach. See
     * sortingFor for why the repository cannot be asked for that last one.
     */
    /**
     * The column being sorted, when the comparison has to happen here rather than on the server.
     *
     * Null for every other sort, which is what the rest of the table tests: a collated sort changes
     * both what the query asks for and what is done with the answer, and nothing else does.
     */
    const collatedSort = useMemo(() => {
        const field = sortBy === 'displayName' ? null : visibleFields.find(candidate => candidate.key === sortBy);
        return field?.sortCollated ? field : null;
    }, [sortBy, visibleFields]);

    const {ordering, fieldSorter} = useMemo(() => {
        const direction = sortDirection === 'descending' ? 'DESC' : 'ASC';
        const field = sortBy === 'displayName' ? null : visibleFields.find(candidate => candidate.key === sortBy);

        /*
         * A collated sort is performed here, so the server is asked for no order it would get
         * wrong - but it is still asked for a STABLE one. The window is capped, and which records
         * fall inside it has to be the same answer twice running, or paging a truncated set would
         * deal a different two thousand each time. The repository's own ordering on the property
         * costs nothing and settles that.
         */
        if (field?.sortCollated) {
            return {
                ordering: field.jcrProperty ? {property: field.jcrProperty, orderType: direction} : null,
                fieldSorter: null
            };
        }

        if (field?.sortJcrProperty) {
            return {
                ordering: {property: field.sortJcrProperty, orderType: direction},
                fieldSorter: null
            };
        }

        return {
            ordering: null,
            fieldSorter: {
                fieldName: field?.sortProperty || 'displayName',
                sortType: direction,
                ignoreCase: true
            }
        };
    }, [sortBy, sortDirection, visibleFields]);

    /**
     * What is being asked of the records, as one constraint.
     *
     * The search's own three ways of matching - full text, the tag list, and the node name as a
     * substring - are an `any`, so a search widens across the three rather than narrowing through
     * them.
     */
    const searchConstraint = useMemo(() => (isSearching ? {
        any: [
            {contains: terms},
            {contains: terms, property: 'j:tagList'},
            // LOWER_CASE lowercases the column server-side, so an upper-case pattern would never
            // match. jContent lowercases the pattern here for the same reason.
            {like: nameTerms, property: 'j:nodename', function: 'LOWER_CASE'},
            // One substring arm per text property, so a fragment from the middle of a word matches.
            // The full-text arms above are whole-word-or-prefix, which is why "rovenc" found nothing
            // while "provence" found 27 - and why the only mid-word matching there used to be on the
            // system name, making it look arbitrary. See searchableTextProperties for what this
            // costs.
            ...searchableTextProperties.map(property => ({
                like: nameTerms,
                property,
                function: 'LOWER_CASE'
            }))
        ]
        // eslint-disable-next-line react-hooks/exhaustive-deps
    } : null), [isSearching, terms, nameTerms, searchablePropertiesKey]);

    // The filters narrow the search: the search is the first member of the same `all`
    const nodeConstraint = useMemo(() => toNodeConstraint(searchConstraint), [searchConstraint, toNodeConstraint]);

    // `language` earns its place alongside the other two because the document declares it
    // `String!`: issued a render early, the operation is rejected outright rather than answering
    // with less, and the table is replaced by the generic error until the store catches up.
    const ready = Boolean(site) && Boolean(contentType) && Boolean(language);

    const {data, loading, error, previousData, refetch} = useQuery(recordQuery, {
        variables: {
            sitePath: `/sites/${site}`,
            type: contentType,
            language,
            // A collated sort compares in the browser, so it reads a window and pages it here;
            // every other sort is ordered by the server and reads exactly the page being shown.
            offset: collatedSort ? 0 : (currentPage - 1) * itemsPerPage,
            limit: collatedSort ? COLLATED_SORT_CAP : itemsPerPage,
            fieldSorter,
            ordering,
            nodeConstraint
        },
        skip: !ready
    });

    // Re-registered on every render, with no dependency list, which is how jContent registers its
    // own, so the entry always refers to the query as it currently stands.
    useEffect(() => {
        registry.addOrReplace('refetcher', REFETCHER, {refetch});

        return () => {
            // Taken out rather than emptied, so a refetch sweep after this table has gone does not
            // have a dead entry to walk. jContent's own `unsetRefetcher` deletes the registry's
            // backing key directly, but `remove` is public API and does the same thing.
            registry.remove('refetcher', REFETCHER);
        };
    });

    /**
     * Reloading once a row menu closes.
     *
     * Some of jContent's actions change a record without telling anybody. `delete`, `rename`,
     * `paste`, `zip` and `unzip` all call `triggerRefetchAll`, which walks the refetcher registry
     * above and so reaches this table; **`lock` and `unlock` do not** - they refetch only their own
     * permission query. The lock lands in the repository and the Lock column keeps showing the old
     * state until something else reloads the page. Verified: the mutation succeeds and this table's
     * own query reports the new lock as soon as it is asked again.
     *
     * There is no close callback to hang this on - neither `ContextualMenu` nor the composed
     * `menuAction` offers one - so the signal is the menu's own portal emptying. ui-extender renders
     * every menu into a single `#menuHolder` div appended to the body, and empties it when the last
     * one has finished closing. Watching that is exact, where a timer or a document click would be
     * guesswork.
     *
     * The reload is deferred past the close because clicking an entry both closes the menu and
     * starts the action: refetching the instant it empties can beat the mutation to the repository
     * and read back the state we are trying to replace. The menu's exit animation covers most of
     * that; this covers the rest.
     */
    useEffect(() => {
        // Looked up the way ui-extender looks it up, and created the same way if this runs first -
        // whichever of us gets there, both then use the one element.
        let holder = document.getElementById('menuHolder');
        if (!holder) {
            holder = document.createElement('div');
            holder.setAttribute('id', 'menuHolder');
            document.body.appendChild(holder);
        }

        let wasOpen = holder.childElementCount > 0;
        let pending = null;

        const observer = new MutationObserver(() => {
            const isOpen = holder.childElementCount > 0;
            if (wasOpen && !isOpen) {
                clearTimeout(pending);
                pending = setTimeout(() => refetch(), MENU_SETTLE_MS);
            }

            wasOpen = isOpen;
        });

        observer.observe(holder, {childList: true});

        return () => {
            observer.disconnect();
            clearTimeout(pending);
        };
    }, [refetch]);

    // Both follow the interface language. Sorting is unaffected by either: it happens on the server
    // against the stored property, which keeps its full precision whatever is drawn here, so two rows
    // from the same day still come back in the right order.
    const dateFormat = useMemo(
        // What the cell shows: the day, and nothing a column does not need in every row.
        () => new Intl.DateTimeFormat(uilang || language || undefined, {dateStyle: 'medium'}),
        [uilang, language]
    );

    const dateTimeFormat = useMemo(
        // What the tooltip shows: the same moment spelled out, down to the minute. A tooltip has room
        // to be unambiguous, so it names the weekday too rather than leaving a bare numeric date to
        // be read in whichever order the reader assumes.
        () => new Intl.DateTimeFormat(uilang || language || undefined, {dateStyle: 'full', timeStyle: 'short'}),
        [uilang, language]
    );

    const renderContext = useMemo(
        () => ({t, dateFormat, dateTimeFormat, site, languages, translatableFields}),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [t, dateFormat, dateTimeFormat, site, languagesKey, translatableFields]
    );

    // The table is told which rows are ticked in the terms it keys them by; the selection is kept
    // as the rows themselves for the benefit of the bar above, which needs more than their paths.
    const selectedPaths = useMemo(() => selection.map(node => node.path), [selection]);
    // Whether what is ticked is a set rather than a record - see ContentTypesSelection, which the
    // toolbar reads too. A boolean rather than the count, so ticking a third row does not rebuild
    // the columns.
    const isBulk = isBulkSelection(selection);

    /*
     * The right-click menus, and why there are three of them.
     *
     * A ContextualMenu draws nothing at all: it renders null and only takes hold of its action's
     * click handler, which is then called with the position of the event. So these cost nothing until
     * one is opened, and it makes no difference where in the table they sit.
     *
     * One each because `actionKey` has to be a prop - it decides which action's handler gets captured
     * when the menu renders, so it cannot be chosen at the moment of opening the way the row context
     * can. jContent picks between the same three keys for the same reasons.
     */
    const rowMenu = useRef();
    const selectionMenu = useRef();
    const unselectedRowMenu = useRef();

    const openContextMenu = (event, row) => {
        const isSelected = selectedPaths.includes(row.path);

        /*
         * Whether this row is being acted on as part of a set, which takes both: a set to belong to,
         * and this row belonging to it. Being ticked is not enough on its own - one ticked row is
         * still one row, and the menu it opens is its own.
         *
         * The context follows the same answer. A row acted on by itself is given its path; one
         * standing for the selection hands over the whole selection instead, and its own path would
         * then be the wrong thing for an action to read.
         */
        const actsOnSelection = isBulk && isSelected;

        const context = {
            currentPath: row.path,
            path: actsOnSelection ? null : row.path,
            paths: actsOnSelection ? selectedPaths : null,
            node: row
        };

        event.stopPropagation();

        if (!isBulk) {
            // Nothing ticked, or one row ticked: either way this is a row, and it gets the same
            // menu as its own three dots.
            rowMenu.current?.(event, context);
        } else if (isSelected) {
            // Part of the selection: what can be done to all of it.
            selectionMenu.current?.(event, context);
        } else {
            // A selection exists but not this row, so the only thing on offer is adding it to one.
            unselectedRowMenu.current?.(event, context);
        }
    };

    const columns = useMemo(() => {
        /**
         * A column heading, as an element rather than the bare string a column label usually is.
         *
         * That is what lets it be narrowed: as a string it is an anonymous flex item that will not shrink
         * below its own width, and a long one pushed the sort arrow out of the cell. The full text stays
         * on hover, the way a truncated name does.
         */
        const headerLabel = (label, sortKey, isSortable) => (
            <>
                <span className={styles.headerLabel} title={label}>{label}</span>
                {isSortable && (
                    <ColumnSortControl
                        label={t('label.sort.column', {column: label})}
                        isSorted={sortBy === sortKey}
                        direction={sortBy === sortKey ? sortDirection : 'ascending'}
                        onToggle={() => toggleSort(sortKey)}
                    />
                )}
            </>
        );

        // A content type's own field can hold anything up to a full rich text body, so it is bounded
        // and scrollable rather than growing the column to fit whatever the longest value happens to
        // be, or wrapping every row to several lines. How wide that bound is depends on what the
        // field holds - see columnWidthFor. `path` is bounded for the same reason: unbounded, a
        // deeply nested site pushes every column after it off screen.
        const fieldColumns = visibleFields.map(field => (field.isDynamic ? {
            key: field.key,
            // An arrow if the hook found either way of ordering it. What is left without one is a
            // multi-valued property, which has no single value to order a row by.
            label: headerLabel(field.label, field.key, Boolean(field.sortJcrProperty || field.sortProperty || field.sortCollated)),
            width: columnWidthFor(field),
            isScrollable: true,
            render: ({value}) => renderDynamicField(field, value, renderContext)
        } : {
            key: field.key,
            label: headerLabel(field.label, field.key, Boolean(field.sortProperty)),
            width: commonColumnWidth(field.key),
            isScrollable: WIDE_COMMON_FIELDS.has(field.key),
            render: ({data: row}) => COMMON_RENDERERS[field.key](row, renderContext)
        }));

        return [
            {
                key: 'displayName',
                label: headerLabel(t('label.table.name'), 'displayName', true),
                width: NAME_COLUMN_WIDTH,
                // Bounded and scrollable, the way every other text column already was. The whole
                // name is in the cell, so hovering it scrolls through the part that does not fit;
                // the tooltip stays as the quicker way to read it.
                isScrollable: true,
                render: ({value, data: row}) => (
                    <span
                        title={value}
                        className={isMarkedForDeletion(row) ? styles.deletedName : undefined}
                    >
                        {ellipsize(value)}
                    </span>
                )
            },
            ...fieldColumns,
            {
                // Renders jContent's own row menu rather than a copy of it: the same registered
                // action its list view uses, so the entries and their behaviour stay in step for
                // free. It hides while a selection is active, as the list view does, because what
                // applies then is a bulk action on the selection, not an action on one row.
                key: 'actions',
                label: '',
                width: '60px',
                // Without this, clicking the menu also toggles the row's checkbox.
                cellProps: {onClick: event => event.stopPropagation()},
                // Kept while a single row is ticked: that is still one row, and the actions it
                // offers are its own. It goes only once there is a set, where what applies is a
                // bulk action on the selection rather than an action on any one of them.
                render: ({data: row}) => (isBulk ? null : (
                    <DisplayAction
                        actionKey="contentItemActionsMenu"
                        path={row.path}
                        render={ButtonRendererNoLabel}
                        buttonProps={{variant: 'ghost', size: 'big'}}
                    />
                ))
            }
        ];
    }, [visibleFields, t, renderContext, isBulk, sortBy, sortDirection, toggleSort]);

    // Falling back to previousData keeps the table on screen while a page or sort change is in
    // flight, instead of collapsing to a loader and back on every click.
    const current = data || previousData;
    // Both queries are the same criteria query with and without a search constraint, so they answer
    // in the same place; past here nothing cares which one ran.
    const connection = current?.jcr?.nodesByCriteria;
    const fetched = useMemo(() => (connection?.nodes || []).map(toRow), [connection]);
    const serverTotal = connection?.pageInfo?.totalCount || 0;

    /**
     * Letters compared the way the language on screen compares them.
     *
     * `sensitivity: 'base'` is what puts an accented word where its unaccented spelling would go,
     * which is the whole reason this sort exists - and it folds case along with it, matching the
     * `ignoreCase` every server-side sort in this table already asks for. `numeric` keeps a column
     * of codes that happen to be numbers out of the 1, 11, 12, 2 order text comparison would give.
     */
    const collator = useMemo(
        () => new Intl.Collator(uilang || language || undefined, {sensitivity: 'base', numeric: true}),
        [uilang, language]
    );

    /**
     * The page, cut from the window after it has been put in order here.
     *
     * Only for a collated sort. Every other sort is ordered and paged by the server, so `fetched`
     * is already the page and slicing it again would be slicing a page out of a page.
     */
    const rows = useMemo(() => {
        if (!collatedSort) {
            return fetched;
        }

        const textOf = row => {
            const label = labelForValue(collatedSort, row?.[collatedSort.key]?.value);
            return (label === null || label === undefined) ? '' : String(label);
        };

        const direction = sortDirection === 'descending' ? -1 : 1;
        const ordered = [...fetched].sort((left, right) => {
            const a = textOf(left);
            const b = textOf(right);

            // A record with no value is not the first word alphabetically, it is simply not in the
            // list - so blanks go last in BOTH directions rather than being promoted to the top the
            // moment the arrow is turned around.
            if (!a || !b) {
                return a === b ? 0 : (a ? -1 : 1);
            }

            return direction * collator.compare(a, b);
        });

        const from = (currentPage - 1) * itemsPerPage;
        return ordered.slice(from, from + itemsPerPage);
    }, [fetched, collatedSort, sortDirection, collator, currentPage, itemsPerPage]);

    const totalItems = serverTotal;

    // Said rather than hidden: past the cap, the rows that were read are in order and the ones
    // beyond it were never looked at, so the order is honest about part of the set and not about
    // the whole of it. See COLLATED_SORT_CAP.
    const sortTruncated = Boolean(collatedSort) && serverTotal > COLLATED_SORT_CAP;

    /*
     * Back to the first page when the one being shown is past the end.
     *
     * Deleting the last row of the last page leaves the offset where it was while the total shrinks
     * under it, so the query asks for records beyond the end and answers with none. That is not the
     * empty state - the total is not zero, the type still has content - so the table draws an empty
     * body under a pager reading page 5 of 4, and only clicking a page number recovers it.
     *
     * The first page rather than the new last one: the rows that were being looked at are gone,
     * and landing somewhere else near the end would be as arbitrary as landing at the start while
     * pretending to be a considered choice.
     */
    useEffect(() => {
        if (totalItems > 0 && (currentPage - 1) * itemsPerPage >= totalItems) {
            setCurrentPage(1);
        }
    }, [totalItems, currentPage, itemsPerPage]);

    // What a bulk action deleted is gone from the rows the refetch brings back, but would otherwise
    // still be selected - and the bar would still be offering to act on it. Dropping whatever the
    // rows no longer contain is how jContent keeps its own selection honest after each load.
    useEffect(() => {
        const live = selection.filter(node => rows.some(row => row.path === node.path));
        if (live.length !== selection.length) {
            onSelectionChange(live);
        }
    }, [rows, selection, onSelectionChange]);

    if (loading && !current) {
        return <Loader size="big" classNameWrapper={styles.centered}/>;
    }

    if (error) {
        return (
            <Typography className={styles.message} variant="body" data-sel-role="content-error">
                {t('label.contentError')}
            </Typography>
        );
    }

    if (totalItems === 0) {
        return (
            <Typography className={styles.message} variant="body" data-sel-role="content-empty">
                {emptyMessage(t, {isSearching, typed, isFiltered: nodeConstraint !== searchConstraint})}
            </Typography>
        );
    }

    return (
        <div className={styles.tableArea}>
            {sortTruncated && (
                <Typography className={styles.sortNotice} variant="caption" data-sel-role="sort-truncated">
                    {t('label.sort.partial', {count: COLLATED_SORT_CAP, total: totalItems})}
                </Typography>
            )}
            {/*
                The table's own rows scroll in here; pagination sits outside this box, in its own
                reserved space below, the way jContent's own content list does - a Table plus a
                separate TablePagination sibling, not one component owning both. DataTable's
                bundled pagination has no scroll boundary of its own to anchor to inside a page
                that can grow taller than the viewport, and ended up drawn over the last rows
                instead of pinned below them.
            */}
            <div className={styles.tableScroll}>
                <DataTable
                    enableSelection
                    enablePagination={false}
                    className={styles.table}
                    data={rows}
                    columns={columns}
                    // Keyed by path rather than by uuid because the path is what the selection is
                    // for: it is the one thing every action in the bar is given, so keying the
                    // table the same way means what comes back from the checkboxes needs no
                    // translation before it can be acted on.
                    primaryKey="path"
                    selection={selectedPaths}
                    data-sel-role="content-types-table"
                    rowProps={({data: row}) => ({
                        'data-sel-role': 'content-row',
                        'data-sel-path': row.path,
                        // Marks the row the side panel is showing, so it reads as the source of
                        // what is on the right rather than as one of a list with nothing chosen.
                        'data-sel-previewed': row.path === previewedPath ? 'true' : undefined,
                        className: row.path === previewedPath ? styles.rowPreviewed : undefined,
                        onContextMenu: event => openContextMenu(event, row),
                        // The row itself opens the panel. The checkbox and the row menu already
                        // stop their own clicks from reaching here, so neither selects a row for
                        // preview as a side effect of what it was actually for.
                        onClick: () => onRowClick(row)
                    })}
                    // The checkboxes deal in paths; the bar above needs the rows themselves, for
                    // their display names and for the two node type flags behind the publish
                    // choice. Resolving them here, against the rows on screen, is what lets the
                    // rest of the module hold the selection as content rather than as identifiers.
                    onChangeSelection={paths => onSelectionChange(rows.filter(row => paths.includes(row.path)))}
                />
            </div>
            <Pagination
                className={styles.tablePagination}
                currentPage={currentPage}
                itemsPerPage={itemsPerPage}
                itemsPerPageOptions={ITEMS_PER_PAGE_OPTIONS}
                totalOfItems={totalItems}
                data-sel-role="content-types-pagination"
                onPageChange={setCurrentPage}
                onItemsPerPageChange={size => {
                    setItemsPerPage(size);
                    setCurrentPage(1);
                }}
            />

            {/* These draw nothing until a row is right-clicked - see openContextMenu above - so they
                sit here rather than inside a row, which a Moonstone table gives no way to reach. */}
            <ContextualMenu setOpenRef={rowMenu} actionKey="contentItemContextActionsMenu"/>
            <ContextualMenu setOpenRef={selectionMenu} actionKey="selectedContentMenu"/>
            <ContextualMenu setOpenRef={unselectedRowMenu} actionKey="notSelectedContentMenu"/>
        </div>
    );
};


export default ContentTypesTable;
