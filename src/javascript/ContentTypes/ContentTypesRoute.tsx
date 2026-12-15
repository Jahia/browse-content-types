import React, {useCallback, useEffect, useState} from 'react';
import {useQuery} from '@apollo/client';
import {shallowEqual, useDispatch, useSelector} from 'react-redux';
import {ContentSidePanel, cmSetSidePanelSelection} from '@jahia/jcontent';
import {useTranslation} from 'react-i18next';
import {Chip, CustomDropdown, Header} from '@jahia/moonstone';
import {ColumnsIcon} from './ColumnsIcon';
import {ContentTypesColumnsPicker} from './ContentTypesColumnsPicker';
import {GET_SITE_CONTENT_TYPES} from './ContentTypes.gql';
import {ContentTypesTable} from './ContentTypesTable';
import {ContentTypesToolBar} from './ContentTypesToolBar';
import {useContentTypeColumns} from './useContentTypeColumns';
import {FilterBar} from './filters/FilterBar/FilterBar';
import {DEFAULT_FILTER_FIELDS, useContentTypeFilters} from './filters/useContentTypeFilters';
import {useRevealFilteredColumns} from './filters/useRevealFilteredColumns';
import {NAMESPACE} from '../ContentTypes.register';
import styles from './ContentTypes.module.scss';
import type {ContentTypesRow} from './ContentTypesRecordQuery';

/**
 * The main pane: names the selected content type, then lists its records.
 *
 * The selection is read from the accordion's path, which is where the side panel writes it, so
 * the pane follows the tree and a reload lands back on the same type.
 */
export const ContentTypesRoute = () => {
    const {t} = useTranslation(NAMESPACE);
    /*
     * `uilang`, not `language`: a content type's display name is a label out of a resource bundle,
     * so it belongs in the language the interface is in, like every other label on screen. The
     * content language is what the VALUES are read in, and it is a different question - a reader
     * looking at French content through an English interface wants an English type name and French
     * values, which is exactly what they get from the table.
     *
     * This is what the columns picker and the settings panel already did for their own labels; the
     * heading and the create button were the two places still asking in the content language, so
     * the button read "New Bien immobilier" to an English reader.
     */
    const dispatch = useDispatch();
    const {site, uilang, path, sidePanelSelection, isFullScreen} = useSelector(state => ({
        site: state.site,
        uilang: state.uilang,
        path: state.jcontent.path,
        // Only what this screen itself needs. The content language, the mode and the ticked rows
        // are the PANEL's business and it reads them from the same store - passing them through
        // here was this module deciding things on its behalf.
        sidePanelSelection: state.jcontent.sidePanelSelection,
        isFullScreen: state.jcontent.previewIsFullScreen
    }), shallowEqual);

    const contentType = (path || '/').substring(1);
    const [search, setSearch] = useState('');

    // A term typed for one type means nothing for the next, and leaving it in the box while the
    // table ignored it would be worse than clearing it.
    useEffect(() => {
        setSearch('');
    }, [contentType]);

    // Apollo already has this from the side panel, so naming the type costs no extra request.
    const {data} = useQuery(GET_SITE_CONTENT_TYPES, {
        variables: {siteKey: site, language: uilang || 'en'},
        skip: !site
    });

    // Owned here rather than inside the table or the toolbar: the toolbar renders the picker, the
    // table renders the columns it chose, and neither can do that from the other's own state. The
    // selection is here for the same reason - the table's checkboxes fill it, the toolbar acts on
    // it.
    const columns = useContentTypeColumns(contentType);
    const [selection, setSelection] = useState<ContentTypesRow[]>([]);

    // Kept in the jContent URL, so a filtered list is a link and the back button removes the last change
    const filters = useContentTypeFilters(columns);
    // A filter that starts to apply shows its column right after the Name column
    useRevealFilteredColumns(filters.filters, filters.fields, columns);

    /*
     * The record the side panel is showing.
     *
     * Two pieces of state for one thing, deliberately. jContent keeps the open/closed truth in its
     * own store as a PATH - `state.jcontent.sidePanelSelection` - and its panel's close button
     * dispatches against that store, so a module holding the selection only in state of its own
     * would find that button did nothing. The node itself is kept here because the provider wants
     * the record, not the path, and this module's rows are the only place it exists: jContent
     * resolves the same way, against the rows its own layout is drawing.
     */
    const [previewNode, setPreviewNode] = useState<ContentTypesRow | null>(null);

    // Closed from inside the panel, or by anything else that writes to that store. Clearing the
    // node here is what takes the panel off screen, the render below asking for both.
    useEffect(() => {
        if (!sidePanelSelection) {
            setPreviewNode(null);
        }
    }, [sidePanelSelection]);

    /*
     * Whether the panel can be offered at all.
     *
     * These arrive from jContent over module federation, and a jContent that does not export
     * them yet answers with undefined rather than failing to load - so the check is what keeps this
     * module working against one. The panel is simply not offered there; everything else is
     * unaffected.
     *
     * Read before anything dispatches one of them rather than just before the panel is drawn. An
     * effect runs even on a render that returned early, so a check sitting below these would be
     * reached only after `cmSetSidePanelSelection()` had already thrown on the very undefined it
     * exists to guard against.
     */
    const hasSidePanel = Boolean(ContentSidePanel && cmSetSidePanelSelection);

    // A record of one type has nothing to do with the next, and the rows it was resolved from are
    // gone. Closed through jContent's own action so its store does not keep a path this screen is
    // no longer showing.
    useEffect(() => {
        if (hasSidePanel) {
            dispatch(cmSetSidePanelSelection(null));
        }
    }, [contentType, dispatch, hasSidePanel]);

    // Both, because they are two stores answering one question and only agreement means open - see
    // previewNode. A stale node whose path the store has moved on from draws nothing.
    const isPanelOpen = hasSidePanel && Boolean(previewNode) && sidePanelSelection === previewNode.path;

    // Stable, so that the table clearing the selection from an effect does not make that effect a
    // dependency on every render.
    const clearSelection = useCallback(() => setSelection([]), []);

    if (!contentType) {
        return <div className={styles.mainPane} data-sel-role="content-types-route"/>;
    }

    const type = data?.jcr?.nodeTypes?.nodes?.find(candidate => candidate.name === contentType);
    // What to call this type on screen, worked out once: the heading shows it and the create button
    // offers it by name, and the two must not disagree.
    const typeLabel = type?.displayName || contentType;

    return (
        <div className={styles.mainPane} data-sel-role="content-types-route">
            {/*
                Moonstone's own Header, which is what jContent's content list uses - see its
                ContentHeader. Taking the component rather than drawing a title and a row of
                controls by hand is what puts the rules in the same places on this screen as on
                every other one: one under the title, one under the toolbar. They are the Header's,
                not this module's, so they follow it rather than drifting from it.

                The type's system name goes in `contentType`, the slot jContent puts the node type
                chip in, rather than under the title as a caption - same information, same place
                a reader of the content list already looks for it.
            */}
            <Header
                title={typeLabel}
                contentType={<Chip color="accent" label={contentType}/>}
                toolbarLeft={
                    <ContentTypesToolBar
                        search={search}
                        contentType={contentType}
                        contentTypeLabel={typeLabel}
                        selection={selection}
                        onSearchChange={setSearch}
                        onClearSelection={clearSelection}
                    />
                }
                toolbarRight={
                    <CustomDropdown
                        variant="ghost"
                        icon={<ColumnsIcon/>}
                        aria-label={t('label.toolbar.columns')}
                        title={t('label.toolbar.columns')}
                        data-sel-role="toolbar-columns"
                    >
                        <ContentTypesColumnsPicker
                            lockedLabel={t('label.table.name')}
                            availableFields={columns.availableFields}
                            visibleFields={columns.visibleFields}
                            toggleField={columns.toggleField}
                            moveField={columns.moveField}
                            resetToDefaults={columns.resetToDefaults}
                        />
                    </CustomDropdown>
                }
            />
            {/*
                The table sits on its own surface, inset from a grey ground - jContent's own
                arrangement, where ContentLayout paints `--color-gray_light` and puts the table in
                a Paper over it. The grey showing around the edge is what separates the list from
                the chrome above it.

                This layer also holds the table to the height the header leaves rather than letting
                it run past the bottom of the pane, which is what `flex: 1 1 0` with `min-height: 0`
                is for.
            */}
            <div className={styles.contentArea}>
                {/*
                    Hidden while the panel is full screen, which is jContent's own behaviour for
                    the same control - its ContentLayout drops the list entirely rather than
                    squeezing it to nothing beside a panel asking for the whole pane.
                */}
                {!(isPanelOpen && isFullScreen) && (
                    <div className={styles.tablePaper}>
                        {/* The row above the items that Moonstone gives to filters: below the toolbar of the Header, on the surface of the table */}
                        <FilterBar
                            fields={filters.fields}
                            filters={filters.filters}
                            defaultFields={DEFAULT_FILTER_FIELDS}
                            data-sel-role="content-types-filter-bar"
                            onChange={filters.setFilters}
                        />
                        <ContentTypesTable
                            contentType={contentType}
                            search={search}
                            visibleFields={columns.visibleFields}
                            selection={selection}
                            translatableFields={columns.translatableFields}
                            languages={columns.languages}
                            searchableTextProperties={columns.searchableTextProperties}
                            filters={filters.filters}
                            toNodeConstraint={filters.toNodeConstraint}
                            previewedPath={isPanelOpen ? previewNode.path : undefined}
                            onSelectionChange={setSelection}
                            onRowClick={node => {
                                // Nothing to open against a jContent that does not export the
                                // panel, and the row click is simply inert there - see hasSidePanel.
                                if (!hasSidePanel) {
                                    return;
                                }

                                // The node for the provider, the path for jContent's store. The
                                // thunk declines while rows are ticked, which is its own rule and
                                // the right one: a bulk selection is not a request to preview one
                                // record. The effect above then clears the node it refused.
                                setPreviewNode(node);
                                dispatch(cmSetSidePanelSelection(node.path));
                            }}
                        />
                    </div>
                )}

                {/*
                    jContent's own panel, not a copy of it: the preview, details, history and
                    usages tabs are whatever is registered on `sidePanelTabsActions`, so this screen
                    shows what the content list shows and follows it when it changes. Preview is
                    first because it registers at position 1, which is also what makes it the tab
                    that opens.

                    The provider is what the tabs read their node from, and it is jContent's too -
                    it is what resolves the form definition, the technical info and whether there is
                    a preview at all. Rendered only with a node, which is what its own contract asks
                    for here.
                */}
                {/*
                    Rendered unconditionally, and with nothing around it: the panel decides whether
                    there is anything to show, and owns its own container and width. The wrapper and
                    the two SCSS rules that used to be here were a copy of jContent's own.
                */}
                {hasSidePanel && <ContentSidePanel node={previewNode}/>}
            </div>
        </div>
    );
};

export default ContentTypesRoute;
