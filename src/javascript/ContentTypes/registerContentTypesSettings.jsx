import React from 'react';
import {registry} from '@jahia/ui-extender';
import {Setting} from '@jahia/moonstone';
import {ContentTypesSettingsPanel} from './ContentTypesSettingsPanel';
import {NAMESPACE} from '../ContentTypes.register';

/**
 * The setting, reached from Administration > site > Settings. The target and the
 * requiredPermission pairing follow what the siteSettings module itself registers for Users and
 * Groups.
 */
const registerContentTypesSettings = () => {
    if (registry.get('adminRoute', 'settings/contentTypes')) {
        return;
    }

    registry.add('adminRoute', 'settings/contentTypes', {
        targets: ['administration-sites:30'],
        icon: <Setting/>,
        label: `${NAMESPACE}:label.settings.title`,
        requiredPermission: 'siteAdminContentTypes',
        isSelectable: true,
        render: () => <ContentTypesSettingsPanel/>
    });
};

export default registerContentTypesSettings;
