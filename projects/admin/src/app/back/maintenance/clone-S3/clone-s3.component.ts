import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../../environments/environment';
import { ToastService } from '../../../common/services/toast.service';
import { FileService, S3_ROOT_FOLDERS } from '../../../common/services/files.service';
import { firstValueFrom } from 'rxjs';
import { S3CloneService } from '../s3-clone.service';


@Component({
  selector: 'app-clone-s3',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './clone-s3.component.html',
  styleUrl: './clone-s3.component.scss'
})
export class CloneS3Component {
    downloadingZip: { [key: string]: boolean } = {};
  // UI state
  started = false;

  // No base prefix: clone to destination root per folder

  // Buckets (required for cross-bucket copy)
  sourceBucket = '';
  destBucket = '';

  // Roots available in storage policy
  roots: Array<{ key: string; selected: boolean; sourceCount: number | null; destCount: number | null; cloning: boolean; progress: number; errors: number; }>
    = Object.values(S3_ROOT_FOLDERS).map(key => ({ key, selected: true, sourceCount: null, destCount: null, cloning: false, progress: 0, errors: 0 }));

  constructor(
    private fileService: FileService,
    private s3: S3CloneService,
    private toastService: ToastService
  ) { }

  // Download all files in a root as a .zip archive
  async downloadRootZip(root: string) {
      this.downloadingZip[root] = true;
    // Dynamically import JSZip for Angular compatibility
    const JSZip = (await import('jszip')).default;
    const entry = this.roots.find(r => r.key === root);
    if (!entry || entry.sourceCount === 0 || entry.sourceCount === null) {
      this.toastService.showError('Téléchargement', 'Aucun fichier à télécharger pour cette racine.');
      return;
    }
    try {
      const prefix = this.sourcePrefix(root);
      let files: any[] = [];
      if (this.sourceBucket) {
        files = await this.s3.listAllObjects(this.sourceBucket, prefix);
        files = files.filter(f => (f.Size || 0) > 0);
      } else {
        files = await firstValueFrom(this.fileService.list_files(prefix));
        files = files.filter(f => f.size && f.size > 0);
      }
      if (!files.length) {
        this.toastService.showError('Téléchargement', 'Aucun fichier trouvé.');
        this.downloadingZip[root] = false;
        return;
      }
      const zip = new JSZip();
      // Fetch and add each file to the zip
      for (const file of files) {
        let filePath = file.Key || file.path;
        // Chemin relatif à la racine sélectionnée
        let relativePath = filePath.startsWith(prefix) ? filePath.slice(prefix.length) : filePath;
        try {
          let blob: Blob;
          if (this.sourceBucket) {
            const url = await this.s3.getSignedUrl(this.sourceBucket, filePath);
            const resp = await fetch(url);
            blob = await resp.blob();
          } else {
            blob = await this.fileService.download_file(filePath);
          }
          zip.file(relativePath, blob);
        } catch (err) {
          console.warn('Erreur téléchargement', filePath, err);
        }
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(zipBlob);
      a.download = `${root}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(a.href);
      this.toastService.showSuccess('Téléchargement', `Archive ${root}.zip générée (${files.length} fichiers)`);
    } catch (err) {
      console.error('Erreur lors du téléchargement .zip', err);
      this.toastService.showError('Téléchargement', 'Erreur lors de la génération de l’archive.');
    } finally {
      this.downloadingZip[root] = false;
    }
  }


  async ngOnInit() {
    // Default buckets from environment if provided
    this.sourceBucket = environment.s3_prod_bucket;
    this.destBucket = environment.s3_sandbox_bucket;
    // Populate counts initially (non-blocking)
    this.refreshCounts();
  }

  // Compute concrete source/destination prefixes for a root (ensures trailing slash)
  private sourcePrefix(root: string): string {
    // Always root-level on source bucket
    return `${root}/`;
  }
  private destPrefix(root: string): string {
    return `${root}/`;
  }

  get bucketError(): string | null {
    if (!this.sourceBucket.trim() || !this.destBucket.trim()) {
      return 'Veuillez renseigner les noms de buckets source et destination.';
    }
    if (this.sourceBucket.trim() === this.destBucket.trim()) {
      return 'Les buckets source et destination doivent être différents.';
    }
    return null;
  }

  private validateBuckets(): boolean {
    this.sourceBucket = this.sourceBucket.trim();
    this.destBucket = this.destBucket.trim();
    if (this.bucketError) {
      this.toastService.showError('Clone S3', this.bucketError);
      return false;
    }
    return true;
  }

  async refreshCounts() {
    if (!this.validateBuckets()) {
      this.roots.forEach(entry => {
        entry.sourceCount = null;
        entry.destCount = null;
      });
      return;
    }
    for (const entry of this.roots) {
      const src = this.sourcePrefix(entry.key);
      const dst = this.destPrefix(entry.key);
      try {
        const [srcObjs, dstObjs] = await Promise.all([
          this.s3.listAllObjects(this.sourceBucket, src),
          this.s3.listAllObjects(this.destBucket, dst)
        ]);
        entry.sourceCount = srcObjs.filter(o => (o.Size || 0) > 0).length;
        entry.destCount = dstObjs.filter(o => (o.Size || 0) > 0).length;
      } catch (e) {
        entry.sourceCount = null;
        entry.destCount = null;
        console.warn('Failed listing for', entry.key, e);
        this.toastService.showError('Clone S3', `Impossible de compter les fichiers pour ${entry.key}.`);
      }
    }
  }

  private getContentTypeFromPath(path: string, fallback = 'application/octet-stream'): string {
    const ext = path.split('.').pop()?.toLowerCase();
    switch (ext) {
      case 'jpg':
      case 'jpeg': return 'image/jpeg';
      case 'png': return 'image/png';
      case 'gif': return 'image/gif';
      case 'webp': return 'image/webp';
      case 'svg': return 'image/svg+xml';
      case 'pdf': return 'application/pdf';
      case 'txt': return 'text/plain';
      case 'json': return 'application/json';
      default: return fallback;
    }
  }

  // Delete all files under destination prefix for a given root
  private async deleteDestination(root: string) {
    if (!this.destBucket) throw new Error('Destination bucket non défini');
    const dst = this.destPrefix(root);
    await this.s3.deletePrefix(this.destBucket, dst);
  }

  // Clone (copy) all files from source to destination for a given root
  async cloneRoot(root: string, alsoDeleteDest = true) {
    if (!this.validateBuckets()) return;
    const entry = this.roots.find(r => r.key === root)!;
    if (entry.cloning) return;
    entry.cloning = true;
    entry.progress = 0;
    entry.errors = 0;
    this.started = true;

    try {
      const src = this.sourcePrefix(root);
      const dst = this.destPrefix(root);
      if (alsoDeleteDest) {
        await this.deleteDestination(root);
      }
      const res = await this.s3.copyPrefix(this.sourceBucket, src, this.destBucket, dst, (done, total) => {
        entry.progress = Math.round((done / total) * 100);
      });
      entry.errors = res.errors;
      this.toastService.showSuccess('Clone S3', `Dossier ${root} cloné (${res.total - res.errors}/${res.total})`);
    } catch (e) {
      console.error('Clone error', root, e);
      this.toastService.showError('Clone S3', `Erreur lors du clonage du dossier ${root}`);
    } finally {
      entry.cloning = false;
      this.started = false;
      // Refresh counts after operation
      this.refreshCounts();
    }
  }

  // Clone all selected roots
  async cloneSelected(alsoDeleteDest = true) {
    if (!this.validateBuckets()) return;
    this.started = true;
    for (const entry of this.roots.filter(r => r.selected)) {
      await this.cloneRoot(entry.key, alsoDeleteDest);
    }
    this.started = false;
  }
}
