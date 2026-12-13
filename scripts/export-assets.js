// Cloudflare Pages ignore les dossiers node_modules, même dans les ressources
// exportées. Metro utilise ce chemin pour l'URL et pour la copie du fichier.
module.exports = function exportAssets(asset) {
  const path = asset.httpServerLocation;
  if (!path.includes('?export_path=')) return asset;

  return {
    ...asset,
    httpServerLocation: path.replaceAll('/node_modules/', '/vendor/'),
  };
};
