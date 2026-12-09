import { CloneS3Component } from './clone-s3.component';
import { maintenanceTargets } from '../../../../environments/maintenance-targets';

describe('CloneS3Component bucket selection', () => {
  function setup() {
    const files = jasmine.createSpyObj('FileService', ['list_files']);
    const s3 = jasmine.createSpyObj('S3CloneService', ['listAllObjects', 'deletePrefix', 'copyPrefix']);
    const toast = jasmine.createSpyObj('ToastService', ['showError', 'showSuccess']);
    const component = new CloneS3Component(files, s3, toast);
    component.roots = component.roots.filter(root => root.key === 'thumbnails');
    return { component, files, s3, toast };
  }

  it('initializes production and sandbox buckets before loading counts', async () => {
    const { component } = setup();
    const refresh = spyOn(component, 'refreshCounts').and.resolveTo();

    await component.ngOnInit();

    expect(component.sourceBucket).toBe(maintenanceTargets.s3_prod_bucket);
    expect(component.destBucket).toBe(maintenanceTargets.s3_sandbox_bucket);
    expect(component.bucketError).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  [
    { source: '', destination: '' },
    { source: 'production', destination: '' },
    { source: ' production ', destination: 'production' },
  ].forEach(({ source, destination }) => {
    it(`blocks invalid buckets "${source}" and "${destination}" without listing or deleting`, async () => {
      const { component, files, s3, toast } = setup();
      component.sourceBucket = source;
      component.destBucket = destination;
      component.roots[0].sourceCount = 99;

      await component.refreshCounts();
      await component.cloneSelected();

      expect(s3.listAllObjects).not.toHaveBeenCalled();
      expect(files.list_files).not.toHaveBeenCalled();
      expect(s3.deletePrefix).not.toHaveBeenCalled();
      expect(s3.copyPrefix).not.toHaveBeenCalled();
      expect(component.roots[0].sourceCount).toBeNull();
      expect(component.started).toBeFalse();
      expect(toast.showError).toHaveBeenCalled();
    });
  });

  it('counts source and destination independently instead of using the current bucket', async () => {
    const { component, files, s3 } = setup();
    component.sourceBucket = ' production ';
    component.destBucket = 'sandbox';
    s3.listAllObjects.and.callFake(async (bucket: string) =>
      bucket === 'production' ? [{ Size: 10 }, { Size: 20 }, { Size: 0 }] : [{ Size: 30 }]
    );

    await component.refreshCounts();

    expect(s3.listAllObjects).toHaveBeenCalledWith('production', 'thumbnails/');
    expect(s3.listAllObjects).toHaveBeenCalledWith('sandbox', 'thumbnails/');
    expect(files.list_files).not.toHaveBeenCalled();
    expect(component.roots[0].sourceCount).toBe(2);
    expect(component.roots[0].destCount).toBe(1);
  });

  it('copies the selected root from production to sandbox', async () => {
    const { component, s3 } = setup();
    component.sourceBucket = 'production';
    component.destBucket = 'sandbox';
    s3.deletePrefix.and.resolveTo(1);
    s3.copyPrefix.and.resolveTo({ total: 2, errors: 0 });
    spyOn(component, 'refreshCounts').and.resolveTo();

    await component.cloneRoot('thumbnails');

    expect(s3.deletePrefix).toHaveBeenCalledOnceWith('sandbox', 'thumbnails/');
    expect(s3.copyPrefix).toHaveBeenCalledOnceWith(
      'production', 'thumbnails/', 'sandbox', 'thumbnails/', jasmine.any(Function)
    );
    expect(component.started).toBeFalse();
  });

  it('shows unavailable counts rather than stale values when listing fails', async () => {
    const { component, s3, toast } = setup();
    component.sourceBucket = 'production';
    component.destBucket = 'sandbox';
    component.roots[0].sourceCount = 99;
    s3.listAllObjects.and.rejectWith(new Error('Access denied'));
    spyOn(console, 'warn');

    await component.refreshCounts();

    expect(component.roots[0].sourceCount).toBeNull();
    expect(component.roots[0].destCount).toBeNull();
    expect(toast.showError).toHaveBeenCalled();
  });
});
