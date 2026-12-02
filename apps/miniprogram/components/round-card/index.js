Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { item: { type: Object, value: {} }, busy: { type: Boolean, value: false } },
  methods: { act(event) { if (!this.data.busy) this.triggerEvent('action', event.currentTarget.dataset); } }
});
