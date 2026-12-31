'use strict';
'require view';
'require ui';
'require fs';

return view.extend({
	load: function() {
		return fs.exec('/sbin/en75_chboot', [ 'check' ]).catch(function() { return null; });
	},

	render: function(res) {
		var cur = (res && res.stdout) ? res.stdout.trim() : _('unknown');

		var doReboot = function() {
			ui.showModal(_('Rebooting…'), [
				E('p', { 'class': 'spinning' }, _('Rebooting OpenWrt. The device will come back on this firmware.'))
			]);
			fs.exec('/sbin/reboot');
		};

		var doStock = function() {
			ui.showModal(_('Reboot to Jio Stock'), [
				E('p', {}, _('Switch the boot bank to the Jio stock firmware and reboot? The device will boot Jio stock; it will no longer be on OpenWrt until you switch back.')),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
					' ',
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						'click': function() {
							ui.showModal(_('Reboot to Jio Stock'), [
								E('p', { 'class': 'spinning' }, _('Switching boot bank to Jio stock and rebooting…'))
							]);
							fs.exec('/usr/libexec/jioboot-to-stock');
						}
					}, _('Switch & Reboot to Jio Stock'))
				])
			]);
		};

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Reboot / Boot Bank')),
			E('div', { 'class': 'cbi-section' }, [
				E('p', {}, _('Current boot bank: ') + E('strong', {}, cur).outerHTML),
				E('div', { 'class': 'cbi-page-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': doReboot
					}, _('Reboot')),
					' ',
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						'click': doStock
					}, _('Reboot to Jio Stock'))
				])
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
