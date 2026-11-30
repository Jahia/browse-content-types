import {registry} from '@jahia/ui-extender';

/** The picker configuration key this module opens CE_API.openPicker with. */
export const LOCATION_PICKER = 'browseContentTypesLocation';

/** The jContent editorial picker, which this one is derived from. */
const BASE_PICKER = 'editorial';

/** The browsing panels jContent registers for its pickers, found by the picker's key. */
const PICKER_ACCORDIONS = ['picker-pages', 'picker-content-folders'];

/**
 * Registers the location picker: jContent's editorial picker, limited to the current site.
 *
 * The picker finds its panels with `registry.find({type: 'accordionItem', target: <picker key>})`, so
 * jContent's own panels are registered again under this key rather than rebuilt. Done on first use,
 * when jContent has registered everything this reads.
 *
 * @returns {string} the key to open the picker with - jContent's editorial picker itself when
 * something this depends on is not there, so the create still works with the site switcher shown.
 */
export const ensureLocationPicker = () => {
    if (registry.get('pickerConfiguration', LOCATION_PICKER)) {
        return LOCATION_PICKER;
    }

    const base = registry.get('pickerConfiguration', BASE_PICKER);
    const accordions = PICKER_ACCORDIONS.map(key => registry.get('accordionItem', key)).filter(Boolean);

    if (!base || accordions.length === 0) {
        return BASE_PICKER;
    }

    accordions.forEach(item => {
        const priority = item.targets?.find(target => target.id === BASE_PICKER)?.priority ?? 50;
        registry.addOrReplace('accordionItem', `${LOCATION_PICKER}-${item.key}`, {
            ...item,
            targets: [{id: LOCATION_PICKER, priority}]
        });
    });

    registry.addOrReplace('pickerConfiguration', LOCATION_PICKER, {
        ...base,
        targets: [],
        pickerDialog: {...base.pickerDialog, displaySiteSwitcher: false}
    });

    return LOCATION_PICKER;
};
