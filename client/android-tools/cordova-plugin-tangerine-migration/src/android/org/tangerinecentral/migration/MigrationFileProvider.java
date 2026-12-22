package org.tangerinecentral.migration;

import androidx.core.content.FileProvider;

/** Own FileProvider class so its authority never collides with another plugin's provider. */
public class MigrationFileProvider extends FileProvider {}
