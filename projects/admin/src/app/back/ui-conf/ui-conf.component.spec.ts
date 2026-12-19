import { FormBuilder } from '@angular/forms';
import { of } from 'rxjs';
import { FileService } from '../../common/services/files.service';
import { UiConfComponent } from './ui-conf.component';

describe('UiConfComponent contact settings', () => {
  it('proposes the template only when contact settings are absent', () => {
    const files = jasmine.createSpyObj<FileService>('FileService', ['list_files']);
    files.list_files.and.returnValue(of([]));
    const component = new UiConfComponent(new FormBuilder(), null!, null!, files);

    component['loadDataInForm']({});
    expect(component.uiForm.get('contact_us.title')?.value).toBe('Bridge-Club de Saint-Orens');
    expect(component.uiForm.get('contact_us.map_query')?.value).toContain('MARCAISSONNE');

    component['loadDataInForm']({ contact_us: { title: '', address: 'Autre adresse', map_query: '' } });
    expect(component.uiForm.get('contact_us.title')?.value).toBe('');
    expect(component.uiForm.get('contact_us.address')?.value).toBe('Autre adresse');
    expect(component.uiForm.get('contact_us.map_query')?.value).toBe('');
  });
});
